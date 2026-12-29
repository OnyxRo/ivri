// The Windows Scheduled Task behind the important jobs. When Ivri isn't
// running at a job's time, Task Scheduler starts it with --run-jobs: a
// headless copy that runs whatever is due and exits (see main.js). When Ivri
// is running, the second copy hands --run-jobs to it and leaves at once, and
// the running Ivri checks its jobs.
//
// The task runs only while you're signed in (no stored password), doesn't
// wake the computer, and starts as soon as it can after a missed time
// (StartWhenAvailable), which covers a laptop that slept through 3 AM.
// It follows the "scheduler.windowsTask" setting and is only rewritten when
// the job schedules change.
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");
const { parseAt } = require("./scheduler");

const TASK_NAME = "Ivri nightly jobs";
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const xmlEsc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c]));
const pad = (n) => String(n).padStart(2, "0");

// One trigger per distinct schedule. "every N minutes" jobs get none (Ivri
// runs those while it's up). Days past the 28th become a daily trigger,
// because Task Scheduler skips months that don't have that day; the headless
// run only does what's actually due, so the extra starts cost a few seconds.
function triggers(schedules, start = "2026-01-01") {
  const seen = new Set(), out = [];
  const add = (key, xml) => { if (!seen.has(key)) { seen.add(key); out.push(xml); } };
  const boundary = (hm) => { const [h, m] = parseAt(hm); return `${start}T${pad(h)}:${pad(m)}:00`; };
  for (const s of schedules) {
    if (s.daily || (s.monthly && s.monthly.day > 28)) {
      const at = s.daily || s.monthly.at;
      add(`d${at}`, `<CalendarTrigger><StartBoundary>${boundary(at)}</StartBoundary><Enabled>true</Enabled><ScheduleByDay><DaysInterval>1</DaysInterval></ScheduleByDay></CalendarTrigger>`);
    } else if (s.weekly) {
      add(`w${s.weekly.day}${s.weekly.at}`, `<CalendarTrigger><StartBoundary>${boundary(s.weekly.at)}</StartBoundary><Enabled>true</Enabled><ScheduleByWeek><WeeksInterval>1</WeeksInterval><DaysOfWeek><${DAYS[s.weekly.day]} /></DaysOfWeek></ScheduleByWeek></CalendarTrigger>`);
    } else if (s.monthly) {
      add(`m${s.monthly.day}${s.monthly.at}`, `<CalendarTrigger><StartBoundary>${boundary(s.monthly.at)}</StartBoundary><Enabled>true</Enabled><ScheduleByMonth><DaysOfMonth><Day>${s.monthly.day}</Day></DaysOfMonth><Months>${MONTHS.map((m) => `<${m} />`).join("")}</Months></ScheduleByMonth></CalendarTrigger>`);
    }
  }
  return out;
}

function taskXml({ schedules, command, args = "", workingDir = "", start }) {
  const t = triggers(schedules, start);
  if (!t.length) return null;
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Starts Ivri to run its nightly jobs (data refresh, bank sync, backups, the monthly memo) when Ivri isn't already running. Managed by Ivri: Settings, Scheduled jobs.</Description></RegistrationInfo>
  <Triggers>
    ${t.join("\n    ")}
  </Triggers>
  <Principals><Principal id="Author"><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings><StopOnIdleEnd>false</StopOnIdleEnd><RestartOnIdle>false</RestartOnIdle></IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT6H</ExecutionTimeLimit>
    <Priority>7</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec><Command>${xmlEsc(command)}</Command>${args ? `<Arguments>${xmlEsc(args)}</Arguments>` : ""}${workingDir ? `<WorkingDirectory>${xmlEsc(workingDir)}</WorkingDirectory>` : ""}</Exec>
  </Actions>
</Task>
`;
}

// What the task starts: the packaged exe, or electron.exe with the app folder
function launchCommand({ isPackaged, execPath, appPath }) {
  if (isPackaged) return { command: execPath, args: "--run-jobs", workingDir: path.dirname(execPath) };
  return { command: execPath, args: `"${path.resolve(appPath)}" --run-jobs`, workingDir: path.resolve(appPath) };
}

function schtasks(args) {
  return new Promise((resolve) => {
    execFile("schtasks", args, { windowsHide: true, timeout: 30000 }, (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout || "") + String(stderr || "") }));
  });
}

// Keep the task in line with the setting and the job schedules.
// state: { read() -> { hash }, write({ hash }) }
function follow({ settings, scheduler, log, launch, state, name = TASK_NAME, run = schtasks, platform = process.platform }) {
  if (platform !== "win32") return () => {};
  let busy = Promise.resolve();
  async function apply() {
    const on = settings.get("scheduler.windowsTask");
    const prev = state.read() || {};
    if (!on) {
      if (prev.hash) {
        const r = await run(["/Delete", "/TN", name, "/F"]);
        log.info("windows task removed", { ok: r.ok });
        state.write({ hash: "" });
      }
      return;
    }
    const xml = taskXml({ schedules: scheduler.important().map((j) => j.schedule), ...launch });
    if (!xml) return;
    const hash = crypto.createHash("sha256").update(xml).digest("hex").slice(0, 16);
    if (hash === prev.hash) return;
    const file = path.join(os.tmpdir(), `ivri-task-${process.pid}.xml`);
    // Task Scheduler wants the XML as UTF-16 with a byte order mark
    fs.writeFileSync(file, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, "utf16le")]));
    try {
      const r = await run(["/Create", "/TN", name, "/XML", file, "/F"]);
      if (r.ok) { state.write({ hash }); log.info("windows task registered", { name, triggers: (xml.match(/<CalendarTrigger>/g) || []).length }); }
      else log.warn("windows task not registered", { out: r.out.trim().slice(0, 300) });
    } finally { fs.rmSync(file, { force: true }); }
  }
  const go = () => { busy = busy.then(apply).catch((err) => log.error("windows task", { error: err.message })); return busy; };
  const off = settings.onChange("scheduler.windowsTask", go);
  go();
  return Object.assign(() => off && off(), { apply: go });
}

module.exports = { TASK_NAME, taskXml, triggers, launchCommand, follow };
