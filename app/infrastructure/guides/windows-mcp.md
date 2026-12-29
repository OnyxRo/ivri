# Mouse and keyboard control

Moves the real pointer and types on the real keyboard. For apps that background control can't reach: games, drawing apps, unusual installers.

## Install

Needs uv (`winget install --id astral-sh.uv -e`).

```powershell
uv tool install windows-mcp
claude mcp add --scope user windows-mcp -- "$env:USERPROFILE\.local\bin\windows-mcp.exe" serve --transport stdio
```

## Use it

- It takes over the screen. Say so first, and stop the moment the user wants the PC back.
- Take one picture, plan several actions from it, then take the next picture.
- Release control when you finish.
