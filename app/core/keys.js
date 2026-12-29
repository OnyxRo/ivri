// Send key presses to Windows from the main process, with no native module:
// one long-lived PowerShell process loads user32 keybd_event through Add-Type
// and then reads commands from stdin. Starting PowerShell takes about half a
// second, so it's started once, ahead of the first press, and kept running.
//
// Commands (one per line): "down <vk> <vk>...", "up <vk>...", "tap <vk>...".
// The parsing of shortcuts like "super+h" is plain JS and tested.
const { spawn } = require("child_process");

const KEYEVENTF_EXTENDEDKEY = 0x1;
const KEYEVENTF_KEYUP = 0x2;

const NAMED = {
  super: 0x5b, win: 0x5b, meta: 0x5b, cmd: 0x5b, command: 0x5b,
  ctrl: 0xa2, control: 0xa2, shift: 0xa0, alt: 0xa4, option: 0xa4,
  space: 0x20, enter: 0x0d, return: 0x0d, tab: 0x09, escape: 0x1b, esc: 0x1b,
  backspace: 0x08, delete: 0x2e, insert: 0x2d, home: 0x24, end: 0x23,
  pageup: 0x21, pagedown: 0x22, left: 0x25, up: 0x26, right: 0x27, down: 0x28,
};
const MODIFIERS = new Set([0x5b, 0xa2, 0xa0, 0xa4]);
// Keys Windows wants flagged as extended
const EXTENDED = new Set([0x5b, 0x5c, 0x2e, 0x2d, 0x24, 0x23, 0x21, 0x22, 0x25, 0x26, 0x27, 0x28]);

// "super+h" -> [0x5B, 0x48]. Modifiers first, in the order given; exactly one
// non-modifier key, last.
function parseShortcut(text) {
  if (typeof text !== "string" || !text.trim()) throw new Error("Empty shortcut");
  const parts = text.toLowerCase().split("+").map((p) => p.trim()).filter(Boolean);
  const vks = parts.map((p) => {
    if (p in NAMED) return NAMED[p];
    if (/^[a-z0-9]$/.test(p)) return p.toUpperCase().charCodeAt(0);
    const f = /^f([1-9]|1[0-9]|2[0-4])$/.exec(p);
    if (f) return 0x70 + Number(f[1]) - 1;
    throw new Error(`Unknown key "${p}" in ${text}`);
  });
  const mods = vks.filter((v) => MODIFIERS.has(v));
  const keys = vks.filter((v) => !MODIFIERS.has(v));
  if (keys.length !== 1) throw new Error(`A shortcut needs exactly one main key: ${text}`);
  return [...new Set(mods), keys[0]];
}

const flagsFor = (vk, up) => (EXTENDED.has(vk) ? KEYEVENTF_EXTENDEDKEY : 0) | (up ? KEYEVENTF_KEYUP : 0);

// The PowerShell side. Each line: "<vk> <flags>,<vk> <flags>,..."
const SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$sig = '[DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);'
$k = Add-Type -MemberDefinition $sig -Name Keys -Namespace IvriInput -PassThru
[Console]::Out.WriteLine('ready')
while ($null -ne ($line = [Console]::In.ReadLine())) {
  if ($line -eq 'quit') { break }
  foreach ($ev in $line.Split(',')) {
    $p = $ev.Trim().Split(' ')
    if ($p.Length -eq 2) { $k::keybd_event([byte]$p[0], 0, [uint32]$p[1], [UIntPtr]::Zero); Start-Sleep -Milliseconds 8 }
  }
  [Console]::Out.WriteLine('ok')
}
`;

// Turn a command into the line the script reads
function encode(cmd, vks) {
  const evs = [];
  if (cmd === "down" || cmd === "tap") for (const vk of vks) evs.push([vk, flagsFor(vk, false)]);
  if (cmd === "up" || cmd === "tap") for (const vk of [...vks].reverse()) evs.push([vk, flagsFor(vk, true)]);
  if (!evs.length) throw new Error(`Unknown key command ${cmd}`);
  return evs.map(([vk, f]) => `${vk} ${f}`).join(",");
}

// PowerShell with redirected output writes its progress bars ("Preparing
// modules for first use") to stderr as CLIXML. That isn't an error; real
// errors come as <S S="Error"> records and are still logged.
function isProgressNoise(chunk) {
  const s = String(chunk).replace(/#< CLIXML/g, "").trim();
  if (!s) return true;
  return /^<Objs[\s>]/.test(s) && !/S="Error"/.test(s) && /S="progress"/.test(s);
}

function createKeySender({ log, platform = process.platform, spawnImpl = spawn } = {}) {
  let ps = null, ready = null;
  const held = new Set(); // vks currently down, released on stop()

  function ensure() {
    if (platform !== "win32") return Promise.reject(new Error("Sending keys only works on Windows"));
    if (ready) return ready;
    ready = new Promise((resolve, reject) => {
      const encoded = Buffer.from(SCRIPT, "utf16le").toString("base64");
      ps = spawnImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
      let buf = "";
      const timer = setTimeout(() => reject(new Error("Key helper didn't start")), 8000);
      ps.stdout.on("data", (d) => {
        buf += d;
        if (buf.includes("ready")) { clearTimeout(timer); resolve(); }
      });
      ps.stderr.on("data", (d) => { if (!isProgressNoise(d)) log?.warn("key helper", { stderr: String(d).slice(0, 300) }); });
      ps.on("error", (err) => { clearTimeout(timer); reject(err); });
      ps.on("exit", (code) => { log?.info("key helper exited", { code }); ps = null; ready = null; });
    });
    ready.catch(() => { ready = null; });
    return ready;
  }

  async function send(cmd, shortcut) {
    const vks = Array.isArray(shortcut) ? shortcut : parseShortcut(shortcut);
    await ensure();
    ps.stdin.write(encode(cmd, vks) + "\n");
    if (cmd === "down") vks.forEach((v) => held.add(v));
    if (cmd === "up" || cmd === "tap") vks.forEach((v) => held.delete(v));
    return true;
  }

  function stop() {
    if (!ps) return;
    try {
      if (held.size) ps.stdin.write(encode("up", [...held]) + "\n");
      ps.stdin.write("quit\n");
      ps.stdin.end();
    } catch {}
    held.clear();
  }

  return {
    warm: () => ensure().then(() => true, (err) => { log?.warn("key helper unavailable", { error: err.message }); return false; }),
    down: (s) => send("down", s),
    up: (s) => send("up", s),
    tap: (s) => send("tap", s),
    releaseAll: () => (held.size ? send("up", [...held]) : Promise.resolve(true)),
    stop,
    held: () => [...held],
  };
}

module.exports = { createKeySender, parseShortcut, encode, isProgressNoise, SCRIPT };
