# Converts a document with Microsoft Word (runs hidden).
# Usage: word-convert.ps1 -In <file> -Out <file> -Format <WdSaveFormat code>
param(
  [Parameter(Mandatory = $true)][string]$In,
  [Parameter(Mandatory = $true)][string]$Out,
  [Parameter(Mandatory = $true)][int]$Format,
  [switch]$Image  # put the input picture into a new document instead of opening it
)
$ErrorActionPreference = "Stop"
$m = [Type]::Missing
$word = $null
$doc = $null
# Opening a PDF makes Word show a "will convert your PDF" notice even when
# hidden, which blocks forever. Turn it off for this run only, then put the
# user's setting back.
$optKey = "HKCU:\Software\Microsoft\Office\16.0\Word\Options"
$hadOpt = $false
$oldOpt = $null
if ([IO.Path]::GetExtension($In).ToLower() -eq ".pdf") {
  if (-not (Test-Path $optKey)) { New-Item -Path $optKey -Force | Out-Null }
  $cur = Get-ItemProperty -Path $optKey -Name DisableConvertPdfWarning -ErrorAction SilentlyContinue
  if ($cur) { $hadOpt = $true; $oldOpt = $cur.DisableConvertPdfWarning }
  Set-ItemProperty -Path $optKey -Name DisableConvertPdfWarning -Value 1 -Type DWord
  $restoreOpt = $true
}
try {
  $word = New-Object -ComObject Word.Application
  $word.Visible = $false
  $word.DisplayAlerts = 0  # no prompts, including the "Word will convert your PDF" notice
  if ($Image) {
    $doc = $word.Documents.Add()
    $pic = $doc.InlineShapes.AddPicture($In)
    # Shrink to fit between the margins, keeping the aspect ratio
    $maxW = $doc.PageSetup.PageWidth - $doc.PageSetup.LeftMargin - $doc.PageSetup.RightMargin
    if ($pic.Width -gt $maxW) { $pic.LockAspectRatio = -1; $pic.Width = $maxW }
  }
  else {
    # Open(FileName, ConfirmConversions, ReadOnly, AddToRecentFiles)
    $doc = $word.Documents.Open($In, $false, $true, $false)
  }
  switch ($Format) {
    17 { $doc.ExportAsFixedFormat($Out, 17) }   # PDF
    18 { $doc.ExportAsFixedFormat($Out, 18) }   # XPS
    2  { $doc.SaveAs2($Out, 2, $m, $m, $false, $m, $m, $m, $m, $m, $m, 65001) }  # plain text, UTF-8
    default { $doc.SaveAs2($Out, $Format, $m, $m, $false) }
  }
  Write-Output "ok"
}
catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
finally {
  if ($doc) { $doc.Close(0) | Out-Null }
  if ($word) {
    $word.Quit()
    [Runtime.InteropServices.Marshal]::ReleaseComObject($word) | Out-Null
  }
  if ($restoreOpt) {
    if ($hadOpt) { Set-ItemProperty -Path $optKey -Name DisableConvertPdfWarning -Value $oldOpt -Type DWord }
    else { Remove-ItemProperty -Path $optKey -Name DisableConvertPdfWarning -ErrorAction SilentlyContinue }
  }
}
