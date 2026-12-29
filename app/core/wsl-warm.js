// Keeps WSL's Linux VM running so Paperless-ngx and Vaultwarden (both in
// WSL Ubuntu) open quickly. The first WSL call after a reboot boots the VM,
// which took 9 to 40 seconds here, and WSL shuts an idle VM down after a
// minute. A sleeping process inside the distro keeps it up.
//
// Starts a minute after Ivri does (so it doesn't compete with logging in),
// follows the "wsl.keepWarm" setting, and comes back if WSL stops it (for
// example `wsl --shutdown`), at most a few times an hour.
const { spawn, execFile } = require("child_process");

function createWslWarm({ settings, log, distro = process.env.IVRI_WSL_DISTRO || "Ubuntu", spawnImpl = spawn, delayMs = 60000 }) {
  let child = null, timer = null, stopped = false;
  const restarts = [];

  // Only when the distro exists, so a PC without WSL never gets a wsl.exe error
  function hasDistro() {
    return new Promise((resolve) => {
      execFile("wsl.exe", ["-l", "-q"], { windowsHide: true, timeout: 15000, encoding: "utf16le" }, (err, out) => {
        if (err) return resolve(false);
        resolve(String(out).split(/\r?\n/).map((l) => l.replace(/\0/g, "").trim()).includes(distro));
      });
    });
  }

  async function start() {
    if (child || stopped || !settings.get("wsl.keepWarm")) return;
    if (!(await hasDistro())) { log.info("wsl keep-warm: no distro", { distro }); return; }
    if (child || stopped || !settings.get("wsl.keepWarm")) return;
    child = spawnImpl("wsl.exe", ["-d", distro, "--exec", "sleep", "infinity"], { windowsHide: true, stdio: "ignore" });
    log.info("wsl keep-warm: on", { distro });
    const me = child;
    me.on("error", () => { if (child === me) child = null; });
    me.on("exit", () => {
      if (child !== me) return;
      child = null;
      if (stopped || !settings.get("wsl.keepWarm")) return;
      const hourAgo = Date.now() - 3600 * 1000;
      while (restarts.length && restarts[0] < hourAgo) restarts.shift();
      if (restarts.length >= 4) { log.warn("wsl keep-warm: stopped too often, leaving it off"); return; }
      restarts.push(Date.now());
      timer = setTimeout(() => start().catch(() => {}), 30000);
    });
  }

  function kill() {
    clearTimeout(timer);
    const c = child;
    child = null;
    if (c) { try { c.kill(); } catch {} }
  }

  settings.onChange("wsl.keepWarm", (on) => { if (on) { stopped = false; start().catch(() => {}); } else { kill(); log.info("wsl keep-warm: off"); } });
  timer = setTimeout(() => start().catch(() => {}), delayMs);

  return {
    stop() { stopped = true; kill(); },
    running: () => !!child,
  };
}

module.exports = { createWslWarm };
