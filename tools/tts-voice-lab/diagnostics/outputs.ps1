$ErrorActionPreference = 'SilentlyContinue'
Write-Output "===== SAPI Audio Outputs (64-bit) ====="
$v = New-Object -ComObject SAPI.SpVoice
$outs = $v.GetAudioOutputs()
Write-Output ("Count = " + $outs.Count)
for ($i = 0; $i -lt $outs.Count; $i++) { Write-Output ($i.ToString().PadLeft(2) + " | " + $outs.Item($i).GetDescription()) }

Write-Output ""
Write-Output "===== SAPI Voices (indices actuales) ====="
$vs = $v.GetVoices()
Write-Output ("Count = " + $vs.Count)
for ($i = 0; $i -lt $vs.Count; $i++) {
  $d = $vs.Item($i).GetDescription()
  if ($d -match 'Spanish|Mexico|Colombia|Spain') { Write-Output ($i.ToString().PadLeft(3) + " | " + $d) }
}

Write-Output ""
Write-Output "===== Adapter log (ultimas 25 lineas) ====="
$log = "$env:LOCALAPPDATA\NaturalVoiceSAPIAdapter\log.txt"
if (Test-Path $log) { Get-Content $log -Tail 25 } else { Write-Output '(no log)' }
