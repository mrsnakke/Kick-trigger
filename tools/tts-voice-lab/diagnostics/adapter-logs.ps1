# Lee logs del adapter y localiza sus archivos
$ErrorActionPreference = 'SilentlyContinue'
function Section($t) { Write-Output ""; Write-Output ("===== " + $t + " =====") }

$log = "C:\Users\MrSna\AppData\Local\NaturalVoiceSAPIAdapter\log.txt"
Section "log.txt - ultimas 120 lineas"
if (Test-Path $log) { Get-Content $log -Tail 120 | Out-String }
else { Write-Output "(no existe)" }

Section "log.txt - tamano / primera linea (version)"
if (Test-Path $log) {
  $fi = Get-Item $log
  Write-Output ("Bytes: " + $fi.Length + "  Modificado: " + $fi.LastWriteTime)
  Get-Content $log -TotalCount 40 | Out-String
}

Section "Buscar NaturalVoiceSAPIAdapter.dll / Installer.exe"
$roots = @('C:\Users\MrSna', 'C:\Program Files', 'C:\Program Files (x86)', 'C:\ProgramData', 'G:\', 'D:\')
foreach ($r in $roots) {
  if (Test-Path $r) {
    Get-ChildItem -Path $r -Recurse -Include 'NaturalVoiceSAPIAdapter*.dll','Installer.exe','TtsApplication.exe' -ErrorAction SilentlyContinue |
      Where-Object { $_.FullName -match 'NaturalVoice' -or $_.Directory.FullName -match 'NaturalVoice' } |
      Select-Object -First 40 | ForEach-Object { Write-Output ($_.LastWriteTime.ToString('yyyy-MM-dd') + '  ' + $_.Length.ToString().PadLeft(12) + '  ' + $_.FullName) }
  }
}

Section "Otras DLLs de engine SAPI registradas"
reg query "HKLM\SOFTWARE\Microsoft\Speech\Voices\Tokens\TTS_MS_ES-MX_SABINA_11.0" /s 2>&1 | Out-String

Section "CLSID de voces SAPI registradas"
reg query "HKLM\SOFTWARE\Classes\CLSID" /s /f "SAPI" 2>&1 | Select-String -Pattern "Natural|Speech" | Select-Object -First 30 | Out-String

Section "FIN"
