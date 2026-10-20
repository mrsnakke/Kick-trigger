$ErrorActionPreference = 'SilentlyContinue'
function Dump($path, $title) {
  Write-Output ""
  Write-Output ("===== " + $title + " =====")
  if (-not (Test-Path $path)) { Write-Output "(no existe)"; return }
  Get-ChildItem $path -Recurse | ForEach-Object {
    $indent = '  ' * (($_.Name.Split('\').Count) - 1)
    $p = Get-ItemProperty $_.PSPath
    Write-Output ($_.PSPath.Replace('Microsoft.PowerShell.Core\Registry::',''))
    $p.PSObject.Properties | Where-Object { $_.Name -notmatch '^PS' } | ForEach-Object {
      Write-Output ('    ' + $_.Name + ' = ' + $_.Value)
    }
  }
}

Dump 'HKLM:\SOFTWARE\Microsoft\Speech\Voices\Tokens' "Desktop SAPI tokens (64)"
Dump 'HKLM:\SOFTWARE\Microsoft\Speech_OneCore\Voices\Tokens' "OneCore tokens (64)"

Write-Output ""
Write-Output "===== CLSID {179F3D56-1B0B-42B2-A962-59B7EF59FE1B} (Sabina Desktop engine) ====="
reg query "HKLM\SOFTWARE\Classes\CLSID\{179F3D56-1B0B-42B2-A962-59B7EF59FE1B}" /s 2>&1 | Out-String

Write-Output "===== OneCore Sabina / Raul CLSID ====="
foreach ($n in @('MSTTS_V110_esMX_SabinaM','MSTTS_V110_esMX_RaulMM')) {
  $k = "HKLM:\SOFTWARE\Microsoft\Speech_OneCore\Voices\Tokens\$n"
  if (Test-Path $k) {
    $p = Get-ItemProperty $k
    Write-Output ($n + ' CLSID=' + $p.CLSID + '  VoicePath=' + $p.'VoicePath' + '  LangDataPath=' + $p.LangDataPath)
  }
}
