// Every setting Ivri knows about, with its type and default. Apps can add
// their own through a "settings" block in their manifest; those keys are
// prefixed with "apps.<id>.".
//
// Types: boolean, string, number, enum (with `values`), url (http or https,
// or empty), map (a flat object of booleans or strings).
// `secret: true` keeps the value out of the renderer and out of the log.

const FULL_APPS = [
  ["homepage", "Homepage"],
  ["stirlingPdf", "Stirling-PDF"],
  ["paperless", "Paperless-ngx"],
  ["miniflux", "Miniflux"],
  ["actual", "Actual"],
];

const MODELS = ["claude-sonnet-5-5", "claude-opus-5-5"];

const SCHEMA = {
  startWithWindows: { type: "boolean", default: false, label: "Start with Windows" },
  // What a fresh start opens (not a restart after an update or a crash)
  "startup.home": { type: "boolean", default: true, label: "Open Ivri Home maximized at start" },
  "home.wallpaper": { type: "boolean", default: false, label: "Ivri Home is the desktop wallpaper" },
  // Actual and Stirling-PDF in Ivri colors and font, with unused tools and menus hidden
  "home.bareApps": { type: "boolean", default: true, label: "Actual and Stirling-PDF in the Ivri look" },
  "startup.ask": { type: "boolean", default: false, label: "Open Ask at start" },
  // The Claude Code tab picks up the last conversation in its folder
  "claudeCode.continue": { type: "boolean", default: true, label: "Claude Code tab continues the last chat" },

  // Scheduled jobs: a Windows Scheduled Task starts Ivri headless to run the
  // important ones when Ivri isn't running at their time (core/jobtask.js)
  "scheduler.windowsTask": { type: "boolean", default: false, label: "Run nightly jobs when Ivri is closed" },

  // Notification dots. Keys are app ids; true means that app's dot is muted.
  "notifications.muted": { type: "map", of: "boolean", default: {}, label: "Muted dots" },

  "claude.apiKey": { type: "string", default: "", secret: true, label: "Claude API key" },
  "claude.model": { type: "enum", values: MODELS, default: "claude-sonnet-5-5", label: "Model" },
  // Server-side refusal fallback (beta). Turn off if the API rejects it.
  "claude.fallbacks": { type: "boolean", default: true, label: "Refusal fallback" },
  "claude.maxTokens": { type: "number", default: 4096, min: 256, max: 64000, label: "Longest answer" },

  // Snippets write match\ivri.yml inside Espanso's config folder. Empty uses
  // Espanso's default on Windows, %APPDATA%\espanso.
  "snippets.espansoDir": { type: "string", default: "", label: "Espanso config folder" },

  // Keep WSL's Linux VM running so Paperless and Vaultwarden open quickly (core/wsl-warm.js)
  "wsl.keepWarm": { type: "boolean", default: false, label: "Keep WSL ready for Paperless and Vaultwarden" },
  "ask.dock": { type: "boolean", default: true, label: "Ask pushes other windows aside instead of covering them" },
  "ask.tabsOnAskScreen": { type: "boolean", default: true, label: "Pages Claude Code opens go to the screen Ask is on" },
  // What does Ivri's background jobs . Ask itself is always Claude Code. claude-code runs the Claude Code installed on this
  // PC (no API key, uses its sign-in); api calls the Claude API with the key above.
  "chat.engine": { type: "enum", values: ["claude-code", "api"], default: "claude-code", label: "Background jobs use" },
  "claudeCode.path": { type: "string", default: "", label: "Claude Code location" },
  "claudeCode.cwd": { type: "string", default: "", label: "Claude Code folder" },
  // The model background jobs and Resolve run on. Sonnet answers noticeably
  // faster than Claude Code's default; "default" uses whatever Claude Code is set to.
  // Ask always uses Claude Code's own default.
  "claudeCode.quickModel": { type: "enum", values: ["sonnet", "haiku", "opus", "default"], default: "sonnet", label: "Model for background jobs" },
  // What Claude Code in Ask may do without asking (it can't show approval prompts here,
  // so anything not allowed is refused):
  //   default            read, search, the web, and open files, folders, apps and links
  //   acceptEdits        that, plus editing files
  //   bypassPermissions  anything at all, no checks (it can delete files)
  //   plan               only make plans
  "claudeCode.permissionMode": { type: "enum", values: ["default", "acceptEdits", "bypassPermissions", "plan"], default: "default", label: "Claude Code permissions" },
  // MCP servers for the Claude Code sessions Ask starts (apps/chat/mcp.js,
  // docs/mcp.md). They reach a session the next time it starts.
  "mcp.googleCalendar": { type: "boolean", default: false, label: "Claude Code can use Google Calendar" },
  "mcp.googleTasks": { type: "boolean", default: false, label: "Claude Code can use Google Tasks" },
  "mcp.googleCredentials": { type: "string", default: "", label: "Google OAuth client file for Claude Code" },

  // The capsule turns to a dark frost over dark windows
  "capsule.autoDark": { type: "boolean", default: true, label: "Darker capsule over dark windows" },
  // Let screen shares (Meet, WhatsApp) and screenshots see the capsule and
  // panels. The glass turns solid while this is on, since it would otherwise
  // capture itself. The teleprompter's reading view stays hidden either way.
  "overlay.showInShares": { type: "boolean", default: true, label: "Show Ivri in screen shares and screenshots" },
  // Which screen the rail sits on with a second monitor plugged in (core/screens.js)
  // Opening a panel pushes other windows aside by its width instead of
  // covering them (a Windows app bar, core/dock.js). Ask follows ask.dock.
  "overlay.squeeze": { type: "boolean", default: true, label: "Open panels push other windows aside instead of covering them" },
  "overlay.screen": { type: "enum", values: ["every", "follow", "main", "monitor"], default: "every", label: "Rail screen" },
  // The rail (and its pop-ups) steps aside while a fullscreen app is in front
  // on its screen: video, slideshows, games (core/fullscreen.js)
  "overlay.hideInFullscreen": { type: "boolean", default: true, label: "Hide the rail while a video, slideshow or game is fullscreen" },

  // Type to open Ask (main.js followAskShortcut, renderer/type-to-open.js):
  // typing with no text box focused in Home or the overlay opens Ask
  // with what you typed, and a global shortcut opens it ready to type
  "typeToOpen.enabled": { type: "boolean", default: true, label: "Typing on Ivri Home or the rail opens Ask" },
  "typeToOpen.shortcut": { type: "string", default: "Ctrl+Alt+Space", label: "Shortcut that opens Ask ready to type" },
};
for (const [key, label] of FULL_APPS) {
  SCHEMA[`fullApps.${key}`] = { type: "url", default: "", label };
}

module.exports = { SCHEMA, FULL_APPS, MODELS };
