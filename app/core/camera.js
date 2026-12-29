// Cameras in Settings, Camera: each webcam Windows knows about, with a switch
// that turns it on or off in Device Manager. Turning one off is how you pick
// which camera apps use, since Windows has no default camera. Changing a
// device needs admin, so Windows asks for permission each time.
const { execFile, spawn } = require("child_process");

const PS = "powershell.exe";
const LIST = "Get-PnpDevice -Class Camera | Where-Object { $_.Present -or $_.Status -eq 'Error' } | Select-Object FriendlyName,InstanceId,Status,Present | ConvertTo-Json -Compress";

// Pure parse of Get-PnpDevice JSON, so it can be tested without Windows
function parseCameras(json) {
  if (!json || !json.trim()) return [];
  let rows = JSON.parse(json);
  if (!Array.isArray(rows)) rows = [rows];
  const seen = new Set();
  return rows
    .filter((r) => r && r.InstanceId && r.Present !== false)
    .map((r) => ({ name: r.FriendlyName || "Camera", id: r.InstanceId, on: r.Status === "OK" }))
    .filter((c) => (seen.has(c.id) ? false : seen.add(c.id)));
}

// The elevated command that flips one device, as base64 for -EncodedCommand
// (instance IDs have backslashes and ampersands, so no quoting games)
function switchCommand(id, on) {
  const quoted = "'" + String(id).replace(/'/g, "''") + "'";
  const inner = `${on ? "Enable" : "Disable"}-PnpDevice -InstanceId ${quoted} -Confirm:$false`;
  const enc = Buffer.from(inner, "utf16le").toString("base64");
  return `Start-Process powershell -Verb RunAs -WindowStyle Hidden -ArgumentList '-NoProfile -EncodedCommand ${enc}'`;
}

function createCamera({ log }) {
  const list = () => new Promise((resolve, reject) => {
    execFile(PS, ["-NoProfile", "-Command", LIST], { windowsHide: true, timeout: 20000 }, (err, out) => {
      if (err) return reject(new Error("Couldn't read the cameras"));
      try { resolve(parseCameras(out)); } catch { reject(new Error("Couldn't read the cameras")); }
    });
  });
  return {
    state: async () => ({ cameras: await list() }),
    async set(id, on) {
      if (process.platform !== "win32") throw new Error("Only on Windows");
      const cams = await list();
      if (!cams.some((c) => c.id === id)) throw new Error("That camera isn't connected");
      if (!on && cams.filter((c) => c.on && c.id !== id).length === 0) throw new Error("That's the only camera on. Turn another one on first");
      log.info("camera", { id, on: !!on });
      const child = spawn(PS, ["-NoProfile", "-Command", switchCommand(id, !!on)], { detached: true, stdio: "ignore", windowsHide: true });
      child.on("error", (e) => log.warn("camera switch failed", { error: e.message }));
      child.unref();
      return true;
    },
  };
}

module.exports = { createCamera, parseCameras, switchCommand };
