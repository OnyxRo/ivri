# Fast web control

Reads and works websites in a separate Chrome kept out of sight. The user's own Chrome, mouse and keyboard are never touched.

## Install

Needs Google Chrome, Node.js, Git for Windows (Git Bash) and uv (`winget install --id astral-sh.uv -e`).

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "<kit>\install.ps1"
```

It downloads Browser Harness (PyPI) and OpenCLI (npm), adds the `fw` command to `~/.local/bin` and a skill to `~/.claude/skills/fast-web`.

## Check it works

```bash
fw <<'PY'
new_tab("https://example.com")
print(look())
PY
```

## Use it

- `do(...)` takes a list of steps by visible name: go, click, fill, key, wait.
- `look()` lists the links, buttons and fields. `text()` gives the readable text.
- Put every step you can foresee in one script. Starting `fw` takes over a second; a step takes far less.
- `fw cli list` shows ready-made commands for popular sites.
- A site that needs signing in: `fw show`, the user signs in, `fw hide`. Never banks or the main email, since any program on the PC can reach this Chrome.
