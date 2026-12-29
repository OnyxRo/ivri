# Add-Type compiles its C# with csc.exe every time a helper starts, which
# takes 1 to 3 seconds here (more right after a reboot). Add-CachedType
# compiles once into a DLL under %LOCALAPPDATA%\ivri\pstypes, named by
# a hash of the source, and later starts just load that DLL. Changing the
# C# changes the hash, so a stale DLL is never used. Dot-source this file.
function Add-CachedType {
  param(
    [Parameter(Mandatory = $true)][string]$TypeDefinition,
    [string[]]$ReferencedAssemblies = @(),
    [string]$Name = "ivri"
  )
  $dir = Join-Path $env:LOCALAPPDATA "ivri\pstypes"
  $key = $TypeDefinition + "|" + ($ReferencedAssemblies -join ",") + "|" + $PSVersionTable.PSVersion + "|" + [IntPtr]::Size
  $sha = [System.Security.Cryptography.SHA1]::Create()
  $hash = -join ($sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($key))[0..7] | ForEach-Object { $_.ToString("x2") })
  $dll = Join-Path $dir "$Name-$hash.dll"
  if (Test-Path -LiteralPath $dll) {
    try {
      foreach ($a in $ReferencedAssemblies) { Add-Type -AssemblyName $a -ErrorAction SilentlyContinue }
      Add-Type -LiteralPath $dll -ErrorAction Stop
      return
    } catch {
      # A broken or locked copy: fall through and compile in memory
      Add-Type -ReferencedAssemblies $ReferencedAssemblies -TypeDefinition $TypeDefinition
      return
    }
  }
  try {
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    $tmp = Join-Path $dir ("$Name-$hash." + [guid]::NewGuid().ToString("n") + ".tmp.dll")
    Add-Type -ReferencedAssemblies $ReferencedAssemblies -TypeDefinition $TypeDefinition -OutputAssembly $tmp -OutputType Library -ErrorAction Stop
    # Another helper may have written it meanwhile; either copy is the same
    try { Move-Item -LiteralPath $tmp -Destination $dll -ErrorAction Stop } catch { Remove-Item -LiteralPath $tmp -ErrorAction SilentlyContinue }
    foreach ($a in $ReferencedAssemblies) { Add-Type -AssemblyName $a -ErrorAction SilentlyContinue }
    Add-Type -LiteralPath $dll -ErrorAction Stop
    # Older builds of this helper's types
    Get-ChildItem -LiteralPath $dir -Filter "$Name-*.dll" | Where-Object { $_.FullName -ne $dll -and $_.Name -notlike "*.tmp.dll" } | Remove-Item -ErrorAction SilentlyContinue
  } catch {
    Add-Type -ReferencedAssemblies $ReferencedAssemblies -TypeDefinition $TypeDefinition
  }
}
