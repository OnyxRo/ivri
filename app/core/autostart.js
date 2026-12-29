// Start with Windows, behind the "startWithWindows" setting.
//
// Packaged, Electron registers the app's own exe. Run from source on
// Windows, it registers scripts/ivri.vbs under wscript.exe: the supervisor
// that starts Ivri with no console and starts it again if it crashes.
// Elsewhere from source, electron gets the app folder as its argument.
const path = require("path");

function loginItemOptions({ on, isPackaged, execPath, appPath, platform = process.platform, windir = process.env.SystemRoot || "C:\\Windows" }) {
  const opts = { openAtLogin: !!on, path: execPath, args: [] };
  if (isPackaged) return opts;
  if (platform === "win32") {
    opts.path = path.win32.join(windir, "System32", "wscript.exe");
    opts.args = [path.win32.join(path.win32.resolve(appPath), "scripts", "ivri.vbs")];
  } else opts.args = [path.resolve(appPath)];
  return opts;
}

// Apply the setting now and whenever it changes. Returns a function that
// stops following the setting.
function followSetting({ app, settings, log, platform = process.platform }) {
  function apply(on) {
    if (platform !== "win32" && platform !== "darwin") {
      log?.info("start with Windows: not supported here", { platform });
      return;
    }
    const opts = loginItemOptions({ on, isPackaged: app.isPackaged, execPath: process.execPath, appPath: app.getAppPath(), platform });
    try {
      app.setLoginItemSettings(opts);
      log?.info("start with Windows", { on: !!on });
    } catch (err) {
      log?.error("start with Windows failed", { error: err.message });
    }
  }
  // Only touch the registry when the stored setting and Windows disagree
  try {
    const cur = app.getLoginItemSettings(loginItemOptions({ on: true, isPackaged: app.isPackaged, execPath: process.execPath, appPath: app.getAppPath(), platform }));
    if (!!cur.openAtLogin !== !!settings.get("startWithWindows")) apply(settings.get("startWithWindows"));
  } catch {
    apply(settings.get("startWithWindows"));
  }
  return settings.onChange("startWithWindows", (on) => apply(on));
}

module.exports = { loginItemOptions, followSetting };
