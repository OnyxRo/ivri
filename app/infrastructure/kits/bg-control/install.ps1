# Installs bg-control, an MCP server that works Windows apps in the background, and adds it to Claude Code.
$ErrorActionPreference = "Stop"
if (-not (Get-Command uv -ErrorAction SilentlyContinue)) { throw "uv isn't installed. Run: winget install --id astral-sh.uv -e, then open a new terminal" }
if (-not (Get-Command claude -ErrorAction SilentlyContinue)) { throw "Claude Code isn't installed" }
uv tool install --force $PSScriptRoot
if ($LASTEXITCODE) { throw "bg-control didn't install" }
$exe = Join-Path (uv tool dir --bin) "bg-control.exe"
$ErrorActionPreference = "Continue"
claude mcp get bg-control *> $null
if ($LASTEXITCODE) { claude mcp add --scope user bg-control -- $exe }
"Installed. Start a new Claude Code chat (or run /mcp) so it connects."
