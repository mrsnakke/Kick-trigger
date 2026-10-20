# Inspecciona la instalacion del NaturalVoiceSAPIAdapter
$ErrorActionPreference = 'SilentlyContinue'
function Section($t) { Write-Output ""; Write-Output ("===== " + $t + " =====") }

$dirs = @(
  "C:\Users\MrSna\AppData\Local\NaturalVoiceSAPIAdapter",
  "$env:ProgramFiles\NaturalVoiceSAPIAdapter",
  "${env:ProgramFiles(x86)}\NaturalVoiceSAPIAdapter"
)

Section "Contenido de carpetas del adapter"
foreach ($d in $dirs) {
  if (Test-Path $d) {
    Write-Output ("--- " + $d + " ---")
    Get-ChildItem -Path $d -Recurse -ErrorAction SilentlyContinue |
      ForEach-Object { Write-Output ($_.LastWriteTime.ToString('yyyy-MM-dd HH:mm') + '  ' + $_.Length.ToString().PadLeft(12) + '  ' + $_.FullName) }
  } else {
    Write-Output ("(no existe) " + $d)
  }
}

Section "Registro: HKLM\SOFTWARE\NaturalVoiceSAPIAdapter"
reg query "HKLM\SOFTWARE\NaturalVoiceSAPIAdapter" /s 2>&1 | Out-String

Section "Registro: HKCU\SOFTWARE\NaturalVoiceSAPIAdapter"
reg query "HKCU\SOFTWARE\NaturalVoiceSAPIAdapter" /s 2>&1 | Out-String

Section "Busqueda global 'NaturalVoice' en HKLM\SOFTWARE\Microsoft\Speech"
reg query "HKLM\SOFTWARE\Microsoft\Speech" /s /f "NaturalVoice" 2>&1 | Out-String

Section "Busqueda 'NaturalVoiceSAPI' en HKLM\SOFTWARE\Classes"
reg query "HKLM\SOFTWARE\Classes" /s /f "NaturalVoiceSAPI" 2>&1 | Out-String

Section "TokenEnums"
Get-ChildItem 'HKLM:\SOFTWARE\Microsoft\Speech\Voices\TokenEnums' -ErrorAction SilentlyContinue | ForEach-Object { Write-Output $_.PSChildName }
Get-ChildItem 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Speech\Voices\TokenEnums' -ErrorAction SilentlyContinue | ForEach-Object { Write-Output ("WOW: " + $_.PSChildName) }

Section "FIN"
