$ErrorActionPreference = 'SilentlyContinue'
function Section($t) { Write-Output ""; Write-Output ("===== " + $t + " =====") }

Section "SAPI.SpVoice enumeration (32-bit process)"
$v = New-Object -ComObject SAPI.SpVoice
$voices = $v.GetVoices()
Write-Output ("Count = " + $voices.Count)
for ($i = 0; $i -lt $voices.Count; $i++) { Write-Output ($i.ToString() + " | " + $voices.Item($i).GetDescription()) }
Write-Output ("Is64BitProcess = " + [System.Environment]::Is64BitProcess)

Section "Registro Speech\Voices (64) completo"
Get-ChildItem 'HKLM:\SOFTWARE\Microsoft\Speech\Voices' | ForEach-Object { Write-Output $_.PSChildName }
Get-ChildItem 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Speech\Voices' | ForEach-Object { Write-Output ("WOW: " + $_.PSChildName) }

Section "Valores CLSID de tokens 64-bit"
Get-ChildItem 'HKLM:\SOFTWARE\Microsoft\Speech\Voices\Tokens' | ForEach-Object {
  $p = Get-ItemProperty $_.PSPath
  Write-Output ($_.PSChildName + '  ->  ' + $p.CLSID + '  | VoicePath=' + $p.VoicePath)
}
Get-ChildItem 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Speech\Voices\Tokens' | ForEach-Object {
  $p = Get-ItemProperty $_.PSPath
  Write-Output ('WOW ' + $_.PSChildName + '  ->  ' + $p.CLSID + '  | VoicePath=' + $p.VoicePath)
}
