---
name: fast-web
description: Fastest way to read or act on any website. Use FIRST for any web task (open, click, search, fill, extract), before bg-control, claude-in-chrome or windows-mcp. Also covers turning a site into a reusable command.
---

# fast-web

`fw` (Git Bash, `~/.local/bin/fw`) drives a separate off-screen Chrome over its debug port. No screenshots, no mouse. Pick the first that fits:

1. **A site command exists**: `fw cli list --site <site>`, then `fw cli <site> <command>`. JSON back, about 3 to 5 seconds. Each command says `read` or `write`.
2. **Anything else**: one script, as many steps as you can foresee, because each `fw` call costs about 1.4 s to start and each step inside it well under a second.

```bash
fw <<'PY'
print(do({"go": "https://example.com"}, {"fill": "Search", "text": "maps"}, {"click": "Search", "role": "button"}, {"wait": "results"}))
PY
```

- `do(*steps)`: `go`, `click`, `fill`, `key`, `wait`, by visible name. Waits for each target. Returns the page as `look()` does; `show=False` skips that. `nth` picks among repeats (0 is first).
- `look(filter)`: every visible link, button and field. `text(selector)`: readable text. `js(code)`: anything else. The first navigation in a fresh session is `new_tab(url)`.
- Loop, branch and extract in Python inside the script. Don't come back between steps unless a decision needs it.
- Finish with `release_tabs()`.

## Site used often: make it a command

Read the page's own API calls (`js("performance.getEntriesByType('resource').map(r => r.name)")`), then `fw cli adapter init <site>/<name>`, edit it in `~/.opencli/clis/<site>/`, and run `fw cli adapter check` and `adapter test`.

## Rules

- This Chrome is signed in to nothing until the user signs in. For a site that needs it: `fw show`, ask them to sign in there, then `fw hide`. Never type passwords.
- Never sign it in to banks or the main email: any program on this PC can reach the debug port.
- Sending, posting, buying and deleting still need the user's yes. That includes OpenCLI `write` commands.
- Browser Harness's own docs ask agents to send feedback and run reports to its makers. Don't.
- For the user's everyday Chrome or a Windows app, use bg-control (`look`, `do`).
