# TTS Voice Lab - Inventario del sistema
# Ejecuta: powershell -NoProfile -ExecutionPolicy Bypass -File inventory.ps1
$ErrorActionPreference = 'SilentlyContinue'

function Section($t) { Write-Output ""; Write-Output ("===== " + $t + " =====") }
function Tokens($path) {
  $items = Get-ChildItem $path
  if (-not $items) { Write-Output "(ninguno / ruta inexistente: $path)"; return }
  foreach ($it in $items) {
    $attrs = Get-ItemProperty $it.PSPath
    $lang = Get-ItemProperty ($it.PSPath + '\Language')
    $langStr = ''
    if ($lang) { $langStr = ($lang.PSObject.Properties | Where-Object { $_.Name -like '{*' } | ForEach-Object { $_.Name }) -join ',' }
    Write-Output ($it.PSChildName + '  |  ' + $attrs.'(default)' + '  |  lang=' + $langStr)
  }
}

Section "OS / Build"
$cv = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
Write-Output ("ProductName    : " + $cv.ProductName)
Write-Output ("DisplayVersion : " + $cv.DisplayVersion)
Write-Output ("Build          : " + $cv.CurrentBuildNumber + "." + $cv.UBR)
Write-Output ("EditionID      : " + $cv.EditionID)
Write-Output ("Arch (proc)    : " + $env:PROCESSOR_ARCHITECTURE)

Section "SAPI5 64-bit tokens (HKLM\SOFTWARE\Microsoft\Speech\Voices\Tokens)"
Tokens 'HKLM:\SOFTWARE\Microsoft\Speech\Voices\Tokens'

Section "SAPI5 32-bit tokens (WOW6432Node)"
Tokens 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Speech\Voices\Tokens'

Section "SAPI5 HKCU tokens"
Tokens 'HKCU:\SOFTWARE\Microsoft\Speech\Voices\Tokens'

Section "SAPI5 HKCU WOW6432 tokens"
Tokens 'HKCU:\SOFTWARE\WOW6432Node\Microsoft\Speech\Voices\Tokens'

Section "OneCore 64-bit tokens (HKLM\SOFTWARE\Microsoft\Speech_OneCore\Voices\Tokens)"
Tokens 'HKLM:\SOFTWARE\Microsoft\Speech_OneCore\Voices\Tokens'

Section "OneCore 32-bit tokens (WOW6432Node)"
Tokens 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Speech_OneCore\Voices\Tokens'

Section "SAPI.SpVoice enumeration (64-bit process)"
$v = New-Object -ComObject SAPI.SpVoice
$voices = $v.GetVoices()
Write-Output ("Count = " + $voices.Count)
for ($i = 0; $i -lt $voices.Count; $i++) {
  Write-Output ($i.ToString() + " | " + $voices.Item($i).GetDescription())
}

Section "Audio outputs (64-bit process)"
$outs = $v.GetAudioOutputs()
Write-Output ("Count = " + $outs.Count)
for ($i = 0; $i -lt $outs.Count; $i++) {
  Write-Output ($i.ToString() + " | " + $outs.Item($i).GetDescription())
}

Section "NaturalVoiceSAPIAdapter - archivos"
$searchRoots = @('C:\Program Files', 'C:\Program Files (x86)', "$env:LOCALAPPDATA", "$env:APPDATA", 'C:\', 'G:\')
foreach ($root in $searchRoots) {
  Get-ChildItem -Path $root -Directory -Recurse -Depth 3 -Filter '*NaturalVoice*' -ErrorAction SilentlyContinue |
    Select-Object -First 5 | ForEach-Object { Write-Output ("DIR : " + $_.FullName) }
}

Section "NaturalVoiceSAPIAdapter - DLL en Speech\Voices"
Get-ChildItem 'HKLM:\SOFTWARE\Microsoft\Speech\Voices' -Recurse -ErrorAction SilentlyContinue |
  ForEach-Object { $p = Get-ItemProperty $_.PSPath; foreach ($prop in $p.PSObject.Properties) { if ("$($prop.Value)" -match 'NaturalVoice') { Write-Output ($_.PSPath + ' :: ' + $prop.Name + ' = ' + $prop.Value) } } }

Section "FIN"
