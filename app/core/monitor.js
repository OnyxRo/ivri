// The second monitor's on/off switch in Settings, General. Off is Windows'
// "PC screen only" (DisplaySwitch /internal), on is "Extend" (/extend), the
// same as Win+P. Windows can't tell an unplugged monitor from one switched
// off this way, so "off" just means only one screen is in use.
const { spawn } = require("child_process");
const path = require("path");

function createMonitor({ screen, log }) {
  const exe = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "DisplaySwitch.exe");
  return {
    state: () => ({ screens: screen.getAllDisplays().length }),
    set(on) {
      if (process.platform !== "win32") throw new Error("Only on Windows");
      const arg = on ? "/extend" : "/internal";
      log.info("monitor", { on: !!on });
      const child = spawn(exe, [arg], { detached: true, stdio: "ignore", windowsHide: true });
      child.on("error", (e) => log.warn("DisplaySwitch failed", { error: e.message }));
      child.unref();
      return true;
    },
  };
}

module.exports = { createMonitor };
