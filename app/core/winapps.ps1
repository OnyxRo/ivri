# Lists the apps in the Start menu (desktop and Store apps, like Netflix) with
# their icons, for the search box on Ivri Home. Writes JSON to -Out:
#   [{ name, id, icon }]  where icon is a PNG file in -IconDir (or "")
# The icon comes from the shell itself (shell:AppsFolder\<id>), the same
# picture the Start menu draws, so Store apps get their real logo.
param([Parameter(Mandatory)][string]$Out, [Parameter(Mandatory)][string]$IconDir, [int]$Size = 64)
$ErrorActionPreference = "Stop"

# C# compiled once and kept as a DLL (cached-type.ps1), so this starts quickly
. (Join-Path $PSScriptRoot "cached-type.ps1")
Add-CachedType -Name winapps -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public static class IvriAppIcon {
  [ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItemImageFactory { [PreserveSig] int GetImage(SIZE size, int flags, out IntPtr phbm); }
  [StructLayout(LayoutKind.Sequential)] struct SIZE { public int cx, cy; public SIZE(int x, int y) { cx = x; cy = y; } }
  [StructLayout(LayoutKind.Sequential)] struct BITMAP { public int bmType, bmWidth, bmHeight, bmWidthBytes; public short bmPlanes, bmBitsPixel; public IntPtr bmBits; }

  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHCreateItemFromParsingName(string path, IntPtr pbc, [MarshalAs(UnmanagedType.LPStruct)] Guid riid, [MarshalAs(UnmanagedType.Interface)] out IShellItemImageFactory item);
  [DllImport("gdi32.dll")] static extern int GetObject(IntPtr h, int size, ref BITMAP bm);
  [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr h);

  // Saves the app's icon as a PNG, keeping its transparency. False if the shell has none.
  public static bool Save(string appId, int size, string file) {
    IShellItemImageFactory f;
    try { SHCreateItemFromParsingName("shell:AppsFolder\\" + appId, IntPtr.Zero, typeof(IShellItemImageFactory).GUID, out f); }
    catch { return false; }
    IntPtr hbm;
    // 0x1 bigger size ok, 0x4 icon only (no thumbnail)
    if (f.GetImage(new SIZE(size, size), 0x5, out hbm) != 0 || hbm == IntPtr.Zero) return false;
    try {
      BITMAP bm = new BITMAP();
      GetObject(hbm, Marshal.SizeOf(typeof(BITMAP)), ref bm);
      if (bm.bmBitsPixel != 32 || bm.bmBits == IntPtr.Zero) {
        using (Bitmap b = Image.FromHbitmap(hbm)) b.Save(file, ImageFormat.Png);
        return true;
      }
      int w = bm.bmWidth, h = Math.Abs(bm.bmHeight);
      byte[] px = new byte[bm.bmWidthBytes * h];
      Marshal.Copy(bm.bmBits, px, 0, px.Length);
      using (Bitmap b = new Bitmap(w, h, PixelFormat.Format32bppPArgb)) {
        BitmapData d = b.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.WriteOnly, PixelFormat.Format32bppPArgb);
        // DIB sections are stored bottom-up
        for (int y = 0; y < h; y++) Marshal.Copy(px, (h - 1 - y) * bm.bmWidthBytes, d.Scan0 + y * d.Stride, w * 4);
        b.UnlockBits(d);
        b.Save(file, ImageFormat.Png);
      }
      return true;
    } finally { DeleteObject(hbm); }
  }
}
"@

New-Item -ItemType Directory -Force -Path $IconDir | Out-Null
$sha = [System.Security.Cryptography.SHA1]::Create()
$seen = @{}
$list = foreach ($a in Get-StartApps) {
  if (-not $a.AppID -or $seen.ContainsKey($a.AppID)) { continue }
  $seen[$a.AppID] = $true
  $hash = -join ($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($a.AppID))[0..7] | ForEach-Object { $_.ToString("x2") })
  $file = Join-Path $IconDir "$hash.png"
  $ok = (Test-Path $file) -or [IvriAppIcon]::Save($a.AppID, $Size, $file)
  [pscustomobject]@{ name = $a.Name; id = $a.AppID; icon = $(if ($ok) { $file } else { "" }) }
}
$json = ConvertTo-Json -InputObject @($list) -Compress
[IO.File]::WriteAllText($Out, $json, (New-Object Text.UTF8Encoding $false))
