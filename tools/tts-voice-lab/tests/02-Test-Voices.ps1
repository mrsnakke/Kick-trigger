# ============================================================
#  TTS Voice Lab - Prueba de audio por voz
#  Renderiza una frase con cada voz objetivo a un WAV y verifica
#  que produjo audio. Opcionalmente la reproduce por un dispositivo.
#
#  Uso:
#    powershell -ExecutionPolicy Bypass -File .\02-Test-Voices.ps1
#    ... -Play                      (ademas de renderizar, suena)
#    ... -Play -OutputIndex 0       (suena por el dispositivo 0)
# ============================================================
[CmdletBinding()]
param(
    [string]$Phrase = 'Hola, esta es una prueba de audio del sistema de voces.',
    [switch]$Play,
    [int]$OutputIndex = -1,
    [string]$OutDir
)

$ErrorActionPreference = 'Stop'
if (-not $OutDir) { $OutDir = Join-Path $PSScriptRoot 'wav' }
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$reportDir = Join-Path (Split-Path -Parent $PSScriptRoot) 'reports'
New-Item -ItemType Directory -Force -Path $reportDir | Out-Null

# Voces objetivo: alias de la app -> fragmento del nombre SAPI (sin acentos)
$targets = @(
    [pscustomobject]@{ alias = '1';  match = 'Sabina Desktop';        label = 'Sabina' },
    [pscustomobject]@{ alias = '3';  match = 'Microsoft Raul';        label = 'Raul' },
    [pscustomobject]@{ alias = '21'; match = 'Alvaro Online';         label = 'Alvaro' },
    [pscustomobject]@{ alias = '22'; match = 'Elvira Online';         label = 'Elvira' },
    [pscustomobject]@{ alias = '23'; match = 'Ximena Online';         label = 'Ximena' },
    [pscustomobject]@{ alias = '24'; match = 'Dalia Online';          label = 'Dalia' },
    [pscustomobject]@{ alias = '25'; match = 'Jorge Online';          label = 'Jorge' }
)

function Get-WavInfo([string]$path) {
    $info = [ordered]@{ ok = $false; bytes = 0; sampleRate = 0; channels = 0; bits = 0; dataSize = 0; seconds = 0 }
    if (-not (Test-Path $path)) { return $info }
    $b = [System.IO.File]::ReadAllBytes($path)
    $info.bytes = $b.Length
    if ($b.Length -lt 44) { return $info }
    $i = 12
    $dataSize = 0
    while ($i -lt ($b.Length - 8)) {
        $id = [System.Text.Encoding]::ASCII.GetString($b, $i, 4)
        $size = [BitConverter]::ToInt32($b, $i + 4)
        if ($id -eq 'fmt ') {
            $info.channels = [BitConverter]::ToInt16($b, $i + 10)
            $info.sampleRate = [BitConverter]::ToInt32($b, $i + 12)
            $info.bits = [BitConverter]::ToInt16($b, $i + 22)
        } elseif ($id -eq 'data') {
            $dataSize = $size
            if ($dataSize -le 0 -or $dataSize -gt ($b.Length - $i - 8)) { $dataSize = $b.Length - $i - 8 }
            break
        }
        $step = 8 + $size
        if ($size % 2 -ne 0) { $step++ }
        if ($step -le 0) { break }
        $i += $step
    }
    $info.dataSize = $dataSize
    $bps = $info.sampleRate * $info.channels * ($info.bits / 8)
    if ($bps -gt 0) { $info.seconds = [math]::Round($dataSize / $bps, 3) }
    $info.ok = ($dataSize -gt 2000)
    return $info
}

$voice = New-Object -ComObject SAPI.SpVoice
$voices = $voice.GetVoices()
$results = @()

Write-Host ("Voces SAPI totales: " + $voices.Count) -ForegroundColor Cyan
Write-Host ''

foreach ($t in $targets) {
    $idx = -1
    $desc = ''
    for ($i = 0; $i -lt $voices.Count; $i++) {
        $d = $voices.Item($i).GetDescription()
        if ($d -like ("*" + $t.match + "*")) { $idx = $i; $desc = $d; break }
    }

    $res = [ordered]@{
        alias    = $t.alias
        label    = $t.label
        match    = $t.match
        index    = $idx
        desc     = $desc
        rendered = $false
        error    = ''
        wav      = ''
        seconds  = 0
        bytes    = 0
        played   = $false
    }

    if ($idx -lt 0) {
        $res.error = 'VOZ NO ENCONTRADA en SAPI'
        Write-Host ("[" + $t.alias + "] " + $t.label + " -> NO ENCONTRADA") -ForegroundColor Red
        $results += $res
        continue
    }

    $safe = ($t.label -replace '[^A-Za-z0-9]', '')
    $wav = Join-Path $OutDir ($t.alias + '_' + $safe + '.wav')
    $text = $Phrase

    try {
        $voice.Voice = $voices.Item($idx)
        $fmt = New-Object -ComObject SAPI.SpAudioFormat
        $fmt.Type = 22   # SAFT22kHz16BitMono
        $fs = New-Object -ComObject SAPI.SpFileStream
        $fs.Format = $fmt
        $fs.Open($wav, 3, $false)   # 3 = SSFMCreateForWrite
        $voice.AudioOutputStream = $fs
        $voice.Speak($text, 0)      # 0 = sincrono
        $fs.Close()
        $res.rendered = $true
        $res.wav = $wav
        $wi = Get-WavInfo $wav
        $res.seconds = $wi.seconds
        $res.bytes = $wi.bytes
        if (-not $wi.ok) { $res.error = 'WAV sin audio suficiente' }
    } catch {
        $res.error = $_.Exception.Message
    }

    if ($Play -and $res.rendered) {
        try {
            $voice2 = New-Object -ComObject SAPI.SpVoice
            $voice2.Voice = $voices.Item($idx)
            if ($OutputIndex -ge 0) {
                $outs = $voice2.GetAudioOutputs()
                if ($outs.Count -gt $OutputIndex) { $voice2.AudioOutput = $outs.Item($OutputIndex) }
            }
            $voice2.Speak($text, 0)
            $res.played = $true
        } catch {
            $res.error = ($res.error + ' | play: ' + $_.Exception.Message).Trim()
        }
    }

    $color = if ($res.rendered -and $res.error -eq '') { 'Green' } else { 'Red' }
    Write-Host ("[" + $t.alias + "] " + $t.label.PadRight(8) + " idx=" + $idx.ToString().PadLeft(3) + "  " + $res.seconds + "s  " + $(if ($res.error) { $res.error } else { 'OK' })) -ForegroundColor $color
    $results += $res
}

$summary = [ordered]@{
    timestamp = (Get-Date).ToString('s')
    phrase    = $Phrase
    total     = $results.Count
    ok        = ($results | Where-Object { $_.rendered -and $_.error -eq '' }).Count
    mapping   = $results
}
$reportFile = Join-Path $reportDir 'voice-test.json'
$summary | ConvertTo-Json -Depth 6 | Set-Content -Path $reportFile -Encoding UTF8

Write-Host ''
Write-Host ("Resultado: " + $summary.ok + "/" + $summary.total + " voces OK") -ForegroundColor Cyan
Write-Host ("Reporte: " + $reportFile)
Write-Host ("WAVs: " + $OutDir)
