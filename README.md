# Ivri

A quiet personal dashboard for Windows. A thin handle sits on the left edge of your screen; push the pointer to it and a small capsule slides out with your tools. Ivri Home is a full page with your calendar, tasks and apps.

Everything runs on your PC. There is no account and no tracking.

## Start it

You need Windows 11 and [Node.js](https://nodejs.org) 22 or newer.

1. Download this repo (Code, Download ZIP) and unzip it, or `git clone` it.
2. Double-click `setup.cmd`. It downloads what Ivri needs (about 400 MB) and starts it.
3. Next time, double-click `app\start-ivri.cmd`.

Ctrl+Alt+O shows or hides the capsule. Quit from the tray icon.

## What works right away

| Tool | What it does |
| --- | --- |
| People | Import a Google Contacts export (CSV or vCard), then search, email and call |
| Tasks | A short to-do list, in the capsule and on Home |
| Notifications | Reminders in plain words: "call Maria at 3pm" |
| Bookmarks | Save the page you're on, with suggested tags |
| Teleprompter | Read a script on screen, kept out of screen shares |
| Beacon Hill Data | Massachusetts bills, votes, hearings, campaign money, elections and budgets. Download the data once from its page (about 230 MB) and it stays current by itself |
| Watched pages | Tells you when a web page changes (Settings) |
| Infrastructure | Every way the assistant can use your PC, with guides it reads and a Set up button for each |
| Screen Control | Help someone on their PC with Quick Assist |

## What needs something installed

Home marks these "not set up yet". Hover a tile to see what it needs.

| Tool | Needs |
| --- | --- |
| Ask | [Claude Code](https://claude.com/claude-code), signed in to your own account |
| Files | [LibreOffice](https://www.libreoffice.org) for documents, `pip install pdf2docx` for PDFs, [ffmpeg](https://ffmpeg.org) for audio and video |
| Calendar and email | Your own Google app key. Settings, Google walks you through it in about five minutes |
| Snippets | [Espanso](https://espanso.org) |
| Actual (budget) | Run `npm install` in `app\servers\actual` |
| yarr (news) | `yarr.exe` from its [releases](https://github.com/nkanaev/yarr/releases) in `app\servers\yarr` |
| Stirling-PDF | Stirling-PDF for Windows, plus its release jar at `app\servers\stirling-pdf\Stirling-PDF.jar` |
| Vaultwarden, Paperless-ngx | WSL with Ubuntu, then `install.sh` in each one's folder under `app\servers` |

## Where your data is

`%APPDATA%\ivri`. Delete that folder and Ivri starts fresh.

Ask runs Claude Code in "open and read" mode. Settings can let it edit files too.

Beacon's data is public records from the Legislature, OCPF, the Secretary of the Commonwealth, Mass.gov, Boston and Congress, with street addresses taken out. It is posted under this repo's "data" release and may have mistakes; check the source before relying on it.

## Changing it

Each tool is a small app in `app/apps/<id>`: `manifest.json`, `service.js` for the background part and `panel.js` for the panel. `app/ARCHITECTURE.md` has the details. Run the tests from `app` with `npm test`.
