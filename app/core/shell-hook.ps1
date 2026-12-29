# Ivri shell hook. Your PowerShell profile loads this (one line Ivri adds).
# Each time the prompt appears it writes this shell's folder to
# %LOCALAPPDATA%\ivri\shells\<process id>.txt, so Bookmarks can save a
# terminal tab in the folder it's in, and the file's time says which tab you
# used last. It also keeps the process folder in step with Set-Location.
# To turn it off, delete the "Ivri" line from your profile.
if (-not $global:__ivriShellDir) {
  $global:__ivriShellDir = Join-Path $env:LOCALAPPDATA "ivri\shells"
  [void][IO.Directory]::CreateDirectory($global:__ivriShellDir)
  $global:__ivriPrompt = $function:prompt
  function global:prompt {
    try {
      $loc = $ExecutionContext.SessionState.Path.CurrentLocation
      if ($loc.Provider.Name -eq "FileSystem") {
        [Environment]::CurrentDirectory = $loc.ProviderPath
        [IO.File]::WriteAllText((Join-Path $global:__ivriShellDir "$PID.txt"), $loc.ProviderPath)
      }
    } catch {}
    if ($global:__ivriPrompt) { & $global:__ivriPrompt } else { "PS $($executionContext.SessionState.Path.CurrentLocation)$('>' * ($nestedPromptLevel + 1)) " }
  }
}
