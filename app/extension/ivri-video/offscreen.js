// Ivri Video, the recorder: an offscreen page that records a tab (picture
// and sound) with MediaRecorder and sends the WebM to Ivri a second at a
// time. Ivri makes it an MP4 in Downloads. Started and stopped by bg.js;
// tabCapture's stream id comes from the popup or the keyboard shortcut.
const IVRI = "http://127.0.0.1:47822";
let recorder = null, stream = null, audio = null, id = null, seq = 0, queue = Promise.resolve();
let started = 0, timer = 0, maxSeconds = 3600, failed = null, ending = false;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tell = (msg) => chrome.runtime.sendMessage(msg).catch(() => {});

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg.target !== "offscreen") return;
  if (msg.type === "start") { start(msg).then(reply, (e) => { cleanup(); reply({ ok: false, message: e.message || "Couldn't record this tab" }); }); return true; }
  if (msg.type === "stop") { stop(); reply({ ok: true }); }
  else if (msg.type === "state") reply(recorder ? { recording: true, id, seconds: Math.floor((Date.now() - started) / 1000) } : { recording: false });
});

async function start(msg) {
  if (recorder) return { ok: false, message: "Already recording" };
  const tab = { chromeMediaSource: "tab", chromeMediaSourceId: msg.streamId };
  stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: tab },
    video: { mandatory: { ...tab, maxWidth: 1920, maxHeight: 1080, maxFrameRate: 30 } },
  });
  // Capturing a tab mutes it; play its sound back so you still hear it
  audio = new AudioContext();
  audio.createMediaStreamSource(stream).connect(audio.destination);
  const type = ["video/webm;codecs=vp8,opus", "video/webm;codecs=vp9,opus", "video/webm"].find((t) => MediaRecorder.isTypeSupported(t));
  recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 4000000, audioBitsPerSecond: 160000 });
  id = msg.id; seq = 0; failed = null; ending = false; maxSeconds = +msg.maxSeconds || 3600;
  recorder.ondataavailable = (e) => { if (e.data && e.data.size) send(e.data); };
  recorder.onstop = finish;
  recorder.onerror = () => { failed = failed || "Chrome stopped the recording"; finish(); };
  // The tab was closed: stop and keep what's there
  stream.getVideoTracks()[0].addEventListener("ended", stop);
  recorder.start(1000);
  started = Date.now();
  timer = setInterval(tick, 1000);
  return { ok: true };
}

function tick() {
  const seconds = Math.floor((Date.now() - started) / 1000);
  tell({ type: "recTick", id, seconds });
  if (seconds >= maxSeconds) { failed = failed || `Stopped at the ${Math.round(maxSeconds / 60)} minute limit`; stop(); }
}

// Pieces go one at a time, in order; a piece Ivri refuses ends the recording
function send(blob) {
  const n = seq++;
  queue = queue.then(async () => {
    if (failed && !/limit/.test(failed)) return;
    const body = await blob.arrayBuffer();
    for (let tries = 0; ; tries++) {
      try {
        const r = await fetch(`${IVRI}/v1/record/chunk?id=${encodeURIComponent(id)}&seq=${n}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body });
        if (r.ok) return;
        const j = await r.json().catch(() => ({}));
        failed = j.error || "Ivri stopped the recording";
        stop();
        return;
      } catch {
        if (tries >= 2) { failed = "Ivri closed during the recording"; stop(); return; }
        await sleep(1000);
      }
    }
  });
}

function stop() {
  if (recorder && recorder.state !== "inactive") recorder.stop();
}

function cleanup() {
  clearInterval(timer);
  if (stream) stream.getTracks().forEach((t) => t.stop());
  if (audio) audio.close().catch(() => {});
  recorder = null; stream = null; audio = null;
}

async function finish() {
  if (ending) return;
  ending = true;
  const rid = id, seconds = Math.floor((Date.now() - started) / 1000);
  cleanup();
  await queue;
  let saving = false;
  try {
    const r = await fetch(`${IVRI}/v1/record/stop`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: rid }) });
    saving = r.ok;
  } catch {}
  tell({ type: "recEnded", id: rid, seconds, saving, error: failed });
}
