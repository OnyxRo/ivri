// Every way the assistant can use this PC, grouped the way the Infrastructure
// page shows them. `check` says how to tell it's ready (see status.js), `kit`
// is a folder in kits/ with an install.ps1, `setting` is an Ivri switch.
const CATALOG = [
  { name: "Websites", icon: "globe-simple", items: [
    { id: "fast-web", name: "Fast web control", what: "Reads and fills in websites in a hidden Chrome", check: { command: "fw" }, kit: "fast-web", needs: "Chrome, uv" },
    { id: "chrome-extension", name: "Claude in Chrome", what: "Works tabs where you're already signed in", check: { manual: "Check in Chrome's extensions" }, needs: "a paid Claude plan" },
    { id: "open-page", name: "Open a page for you", what: "Puts pages and files on the screen you're using", check: { builtin: true } },
  ] },
  { name: "Windows apps", icon: "app-window", items: [
    { id: "bg-control", name: "Background app control", what: "Clicks and types in apps without taking your mouse", check: { command: "bg-control", mcp: "bg-control" }, kit: "bg-control", needs: "uv" },
    { id: "windows-mcp", name: "Mouse and keyboard control", what: "Takes over the pointer, for apps nothing else reaches", check: { command: "windows-mcp", mcp: "windows-mcp" }, needs: "uv" },
  ] },
  { name: "Your accounts", icon: "calendar-blank", items: [
    { id: "google-calendar", guide: "google", name: "Google Calendar", what: "Reads and adds events", check: { setting: "mcp.googleCalendar", file: "mcp.googleCredentials" }, setting: "mcp.googleCalendar", needs: "your own Google app key" },
    { id: "google-tasks", guide: "google", name: "Google Tasks", what: "Reads and adds tasks", check: { setting: "mcp.googleTasks", file: "mcp.googleCredentials" }, setting: "mcp.googleTasks", needs: "your own Google app key" },
  ] },
  { name: "Talking to it", icon: "sparkle", items: [
    { id: "ask", name: "Ask", what: "Claude Code inside Ivri", check: { command: "claude" }, needs: "a Claude account" },
    { id: "reminders", name: "Reminders", what: "Say it in plain words, get a pop-up at that time", check: { builtin: true } },
  ] },
];

module.exports = { CATALOG };
