// What you're doing on the desktop, as something Bookmarks can save and bring
// back: a browser page, a file open in an app, a File Explorer folder, a
// terminal tab in a folder, or an app.
//
// window-state.ps1 reads the window you were last using (skipping Ivri) and
// toState() turns that into a saved state. It's plain JS and tested. openState()
// brings a saved state back.
const path = require("path");
const fs = require("fs");
const os = require("os");
const { execFile, spawn } = require("child_process");
const testmode = require("./testmode");

const PS = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass"];
const BROWSERS = ["chrome", "msedge"];
const SHELL_NAMES = { powershell: "PowerShell", pwsh: "PowerShell 7", cmd: "Command Prompt", bash: "Bash", wsl: "WSL", nu: "Nushell" };

function runPs(args, timeout = 10000) {
  return new Promise((resolve) => {
    execFile("powershell.exe", [...PS, ...args], { windowsHide: true, timeout, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || "").trim(), error: err ? String(stderr || err.message).trim() : null });
    });
  });
}

const exeName = (p) => path.basename(String(p || ""), path.extname(String(p || ""))).toLowerCase();
const lastPart = (p) => String(p || "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() || String(p || "");
const isLocalPath = (p) => /^[a-zA-Z]:[\\/]/.test(String(p || "")) || /^\\\\[^\\]/.test(String(p || ""));
const fileUrl = (p) => "file:///" + String(p).replace(/\\/g, "/").split("/").map((s, i) => (i === 0 ? s.toUpperCase() : encodeURIComponent(s))).join("/");

// Split a Windows command line into arguments (enough for finding a file path)
function splitArgs(cmdline) {
  const out = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m;
  while ((m = re.exec(String(cmdline || "")))) out.push(m[1] ?? m[2]);
  return out;
}

// "Report.docx - Word" -> "Report.docx"; "Spotify Premium" stays
function appTitle(raw) {
  const t = String(raw.title || "").trim();
  return t.replace(/\s+[-–—]\s+[^-–—]+$/u, "").trim() || t;
}

// A dedupe key per state, so saving the same thing again refreshes it
function keyOf(kind, s) {
  if (kind === "page") return s.url;
  if (kind === "file") return isLocalPath(s.path) ? fileUrl(s.path) : s.path;
  if (kind === "folder") return "folder:" + String(s.path).toLowerCase();
  if (kind === "terminal") return `terminal:${s.shell}:${String(s.dir || "").toLowerCase()}${s.command ? `:${s.command}` : ""}`;
  return `app:${String(s.aumid || s.exe || "").toLowerCase()}${s.args && s.args.length ? " " + s.args.join(" ").toLowerCase() : ""}`;
}

// The window description from window-state.ps1 -> { kind, title, sub, state, key },
// or { kind: "browser" } when it's Chrome or Edge (browser.js reads the tab).
// deps.exists(path) and deps.vscodeFolder() are swapped out in tests.
function toState(raw, deps = {}) {
  if (!raw) return null;
  const exists = deps.exists || ((p) => { try { return fs.existsSync(p); } catch { return false; } });
  const name = exeName(raw.exe);
  const make = (kind, state, title, sub) => ({ kind, title: String(title || "").slice(0, 300), sub, state, key: keyOf(kind, state) });

  if (BROWSERS.includes(name)) return { kind: "browser", hwnd: raw.hwnd };

  if (raw.cls === "CabinetWClass" && raw.folder) {
    const shellPlace = raw.folder.startsWith("::");
    return make("folder", { path: raw.folder }, shellPlace ? appTitle(raw) : lastPart(raw.folder), shellPlace ? "Folder" : raw.folder);
  }

  if (raw.doc) {
    return make("file", { path: raw.doc, exe: raw.exe }, lastPart(raw.doc), raw.appName || appTitle({ title: name }));
  }

  if (Array.isArray(raw.shells) && raw.shells.length) {
    // The tab you used last is the shell whose prompt appeared most recently
    const sh = [...raw.shells].sort((a, b) => (b.at || 0) - (a.at || 0))[0];
    const label = SHELL_NAMES[sh.name] || sh.name;
    const dir = sh.dir ? sh.dir.replace(/[\\/]+$/, "") + (/^[a-zA-Z]:$/.test(sh.dir.replace(/[\\/]+$/, "")) ? "\\" : "") : null;
    const st = make("terminal", { shell: sh.name, exe: sh.exe || null, dir, terminal: name === "windowsterminal" ? "wt" : "console" },
      dir ? `${label} in ${lastPart(dir) || dir}` : label, dir || "Home folder");
    // PowerShell doesn't tell Windows when you cd, so without the hook the
    // folder is where the tab started and the newest tab wins, not the last used
    st.needsHook = ["powershell", "pwsh"].includes(sh.name) && !sh.hooked;
    return st;
  }

  if (name === "code" && deps.vscodeFolder) {
    const folder = deps.vscodeFolder();
    if (folder) return make("app", { exe: raw.exe, args: [folder] }, `${lastPart(folder)} in VS Code`, folder);
  }

  // A file passed on the command line (Notepad, Acrobat, image viewers)
  const args = splitArgs(raw.cmdline).slice(1);
  const file = args.find((a) => isLocalPath(a) && path.extname(a) && exists(a) && path.resolve(a).toLowerCase() !== path.resolve(raw.exe || "").toLowerCase());
  if (file) return make("file", { path: file, exe: raw.aumid ? null : raw.exe }, lastPart(file), raw.appName || appTitle(raw));

  if (!raw.exe && !raw.aumid) return null;
  const title = raw.aumid ? appTitle(raw) : raw.appName || appTitle(raw);
  return make("app", { exe: raw.exe, aumid: raw.aumid || null, args: [] }, title, "App");
}

// VS Code's last active window folder, from its own state file
function vscodeFolder() {
  try {
    const p = path.join(process.env.APPDATA || "", "Code", "User", "globalStorage", "storage.json");
    const j = JSON.parse(fs.readFileSync(p, "utf8"));
    const uri = j?.windowsState?.lastActiveWindow?.folder;
    if (!uri || !uri.startsWith("file:///")) return null;
    return require("url").fileURLToPath(uri);
  } catch { return null; }
}

// The window you were last using, as a state. null if there's none.
// IVRI_NO_BROWSER_TAB=1 turns this off too (tests).
async function captureState() {
  // Test mode: no real window is read (the made-up browser tab stands in)
  if (testmode.on) return null;
  if (process.platform !== "win32" || process.env.IVRI_NO_BROWSER_TAB === "1") return null;
  const r = await runPs(["-File", path.join(__dirname, "window-state.ps1"), "-SkipPid", String(process.pid)]);
  if (!r.ok || !r.stdout) return null;
  let raw;
  try { raw = JSON.parse(r.stdout); } catch { return null; }
  return toState(raw, { vscodeFolder });
}

function launch(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    try {
      const p = spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: false, ...opts });
      p.on("error", (e) => resolve({ ok: false, error: e.message }));
      p.unref();
      setTimeout(() => resolve({ ok: true }), 150);
    } catch (e) { resolve({ ok: false, error: e.message }); }
  });
}

const packaged = (exe) => /\\WindowsApps\\/i.test(String(exe || ""));

// How a terminal tab gets opened again. state.command (optional) runs in the
// tab and leaves it open afterwards, e.g. "claude" for a Claude Code tab.
function terminalCommand(s) {
  const shellExe = s.exe && fs.existsSync(s.exe) ? s.exe : { powershell: "powershell.exe", pwsh: "pwsh.exe", cmd: "cmd.exe", wsl: "wsl.exe" }[s.shell] || "powershell.exe";
  const dir = s.dir && fs.existsSync(s.dir) ? s.dir : os.homedir();
  const run = !s.command ? [] : s.shell === "cmd" ? ["/k", s.command] : s.shell === "wsl" ? ["--", "bash", "-lc", `${s.command}; exec bash`] : ["-NoExit", "-Command", s.command];
  if (s.terminal === "wt" || !s.terminal) {
    // A trailing backslash would escape wt's closing quote ("C:\" -> "C:\.")
    return { cmd: "wt.exe", args: ["-w", "0", "nt", "-d", dir.endsWith("\\") ? dir + "." : dir, shellExe, ...run] };
  }
  return { cmd: shellExe, args: run, opts: { cwd: dir } };
}

// Bring a saved state back. Pages go through the caller (it owns the browser).
async function openState(kind, s, external) {
  if (kind === "folder") return launch("explorer.exe", [s.path]);
  if (kind === "file") {
    if (!isLocalPath(s.path)) return external.open(s.path);
    if (!fs.existsSync(s.path)) throw new Error("That file isn't there anymore");
    if (s.exe && !packaged(s.exe) && fs.existsSync(s.exe)) return launch(s.exe, [s.path]);
    return external.openPath(s.path);
  }
  if (kind === "terminal") {
    const t = terminalCommand(s);
    const r = await launch(t.cmd, t.args, t.opts);
    if (r.ok || t.cmd !== "wt.exe") return r;
    // No Windows Terminal: a plain console window in that folder
    const c = terminalCommand({ ...s, terminal: "console" });
    return launch(c.cmd, c.args, c.opts);
  }
  if (kind === "app") {
    // Already open with nothing to pass in: bring its window forward instead of starting another
    if (!(s.args && s.args.length) && s.exe) {
      const r = await runPs(["-File", path.join(__dirname, "window-focus.ps1"), "-Exe", s.exe], 6000);
      if (r.ok && r.stdout === "focused") return { ok: true };
    }
    if (s.aumid) return launch("explorer.exe", [`shell:AppsFolder\\${s.aumid}`]);
    if (!s.exe || !fs.existsSync(s.exe)) throw new Error("That app isn't installed anymore");
    return launch(s.exe, s.args || []);
  }
  throw new Error(`Can't open a ${kind}`);
}

// Add the shell hook to the PowerShell profile (once). Copies shell-hook.ps1
// to %LOCALAPPDATA%\ivri and dot-sources it from the profile, so the
// profile line keeps working wherever this repo lives.
async function installShellHook() {
  // Writes to your real PowerShell profile, so never from a test copy
  if (testmode.on) return { ok: false, error: "Off in test mode" };
  if (process.platform !== "win32") return { ok: false, error: "Only works on Windows" };
  const dir = path.join(process.env.LOCALAPPDATA || os.tmpdir(), "ivri");
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, "shell-hook.ps1");
  fs.copyFileSync(path.join(__dirname, "shell-hook.ps1"), dest);
  const r = await runPs(["-Command", "$PROFILE"]);
  if (!r.ok || !r.stdout) return { ok: false, error: r.error || "Couldn't find the PowerShell profile" };
  const profile = r.stdout.split(/\r?\n/).pop().trim();
  const line = `if (Test-Path "$env:LOCALAPPDATA\\ivri\\shell-hook.ps1") { . "$env:LOCALAPPDATA\\ivri\\shell-hook.ps1" }  # Ivri: lets Bookmarks save this tab's folder`;
  const cur = fs.existsSync(profile) ? fs.readFileSync(profile, "utf8") : "";
  if (cur.includes("ivri\\shell-hook.ps1")) return { ok: true, profile, already: true };
  fs.mkdirSync(path.dirname(profile), { recursive: true });
  fs.writeFileSync(profile, cur + (cur && !cur.endsWith("\n") ? "\r\n" : "") + line + "\r\n");
  return { ok: true, profile };
}

module.exports = { toState, keyOf, splitArgs, appTitle, terminalCommand, captureState, openState, installShellHook, vscodeFolder, fileUrl };
