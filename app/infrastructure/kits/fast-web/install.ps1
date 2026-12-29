# Installs fast web control: Browser Harness, OpenCLI, the separate Chrome's script, the `fw` command
# and the fast-web skill for Claude Code. Safe to run again; it updates what's there.
#   -Root      where the scripts go      -HomeDir   whose .local\bin and .claude to use (for tests)
#   -FilesOnly skips the two downloads
param([string]$Root = "$env:LOCALAPPDATA\fast-web\tools", [string]$HomeDir = $env:USERPROFILE, [switch]$FilesOnly)
$ErrorActionPreference = "Stop"
if (-not $FilesOnly) {
  if (-not (Test-Path "$env:ProgramFiles\Google\Chrome\Application\chrome.exe")) { throw "Google Chrome isn't installed" }
  if (-not (Get-Command uv -ErrorAction SilentlyContinue)) { throw "uv isn't installed. Run: winget install --id astral-sh.uv -e, then open a new terminal" }
  uv tool install "browser-harness==0.1.16"
  if ($LASTEXITCODE) { throw "Browser Harness didn't install" }
  npm install -g "@jackwener/opencli@2.2.0"
  if ($LASTEXITCODE) { throw "OpenCLI didn't install" }
}
$bin = Join-Path $HomeDir ".local\bin"
$skill = Join-Path $HomeDir ".claude\skills\fast-web"
New-Item -ItemType Directory -Force $bin, $skill, (Join-Path $Root "workspace") | Out-Null
Copy-Item "$PSScriptRoot\chrome.ps1" $Root -Force
Copy-Item "$PSScriptRoot\agent_helpers.py" (Join-Path $Root "workspace") -Force
Copy-Item "$PSScriptRoot\SKILL.md" $skill -Force
$fw = [IO.File]::ReadAllText("$PSScriptRoot\fw").Replace("@ROOT@", $Root.Replace("\", "/")).Replace("`r`n", "`n")
[IO.File]::WriteAllText((Join-Path $bin "fw"), $fw)
"Installed. In Git Bash: fw <<'PY' ... PY. Start a new Claude Code chat so it sees the skill."
