# ============================================================
#  TTS Voice Lab - Setup / Auto-reparacion COMPLETA
#
#  Deja las voces funcionando de una sola pasada:
#    1) Parchea la URL del WebSocket del adapter al host NUEVO de
#       Edge (api.msedgeservices.com), workaround del 403 de oct-2026.
#    2) Re-registra el adapter (regsvr32 x64 + x86).
#    3) Expone la voz OneCore Raul al arbol SAPI Desktop.
#    4) Verifica y lista las voces objetivo.
#
#  Se auto-eleva pidiendo UAC. Idempotente: se puede repetir.
#
#  Uso:
#    powershell -ExecutionPolicy Bypass -File .\00-Setup-All.ps1
#    powershell -ExecutionPolicy Bypass -File .\00-Setup-All.ps1 -AdapterPath "E:\Sapi5_v029"
# ============================================================
[CmdletBinding()]
param(
    [string]$AdapterPath,
    [string]$ReportDir,
    [switch]$Elevated
)

$ErrorActionPreference = 'Stop'

if (-not $ReportDir) { $ReportDir = Join-Path (Split-Path -Parent $PSScriptRoot) 'reports' }
New-Item -ItemType Directory -Force -Path $ReportDir | Out-Null
$reportFile = Join-Path $ReportDir 'setup-report.json'

$OldUrl = 'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=6A5AA1D4EAFF4E9FB37E23D68491D6F4&Sec-MS-GEC={Sec-MS-GEC}&Sec-MS-GEC-Version=1-142.0.3595.94'
$NewUrl = 'wss://api.msedgeservices.com/tts/cognitiveservices/websocket/v1?Ocp-Apim-Subscription-Key=6A5AA1D4EAFF4E9FB37E23D68491D6F4&Sec-MS-GEC={Sec-MS-GEC}&Sec-MS-GEC-Version=1-142.0.3595.94'

function Test-IsAdmin {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole(
        [Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Find-Bytes([byte[]]$Hay, [byte[]]$Needle, [int]$Start = 0) {
    if ($Needle.Length -eq 0 -or $Hay.Length -lt $Needle.Length) { return -1 }
    $last = $Hay.Length - $Needle.Length
    for ($i = $Start; $i -le $last; $i++) {
        if ($Hay[$i] -ne $Needle[0]) { continue }
        $ok = $true
        for ($j = 1; $j -lt $Needle.Length; $j++) {
            if ($Hay[$i + $j] -ne $Needle[$j]) { $ok = $false; break }
        }
        if ($ok) { return $i }
    }
    return -1
}

function Set-AdapterUrl([string]$dll) {
    if (-not (Test-Path $dll)) { return 'missing' }
    $bytes = [IO.File]::ReadAllBytes($dll)
    if ((Find-Bytes $bytes ([Text.Encoding]::Unicode.GetBytes('api.msedgeservices.com'))) -ge 0) {
        return 'already'
    }
    $oldB = [Text.Encoding]::Unicode.GetBytes($OldUrl)
    $pos = Find-Bytes $bytes $oldB
    if ($pos -lt 0) { return 'notfound' }
    if (-not (Test-Path ($dll + '.bak'))) { Copy-Item $dll ($dll + '.bak') -Force }
    $newB = [Text.Encoding]::Unicode.GetBytes($NewUrl)
    [Array]::Copy($newB, 0, $bytes, $pos, $newB.Length)
    $total = $oldB.Length + 2
    for ($k = $newB.Length; $k -lt $total; $k++) { $bytes[$pos + $k] = 0 }
    [IO.File]::WriteAllBytes($dll, $bytes)
    return 'patched'
}

if (-not $AdapterPath) {
    foreach ($c in @('E:\Sapi5_v029', 'E:\Sapi5', 'C:\Sapi5')) {
        if (Test-Path (Join-Path $c 'x64\NaturalVoiceSAPIAdapter.dll')) { $AdapterPath = $c; break }
    }
}

if (-not (Test-IsAdmin)) {
    if (-not $AdapterPath) {
        foreach ($c in @('E:\Sapi5_v029', 'E:\Sapi5', 'C:\Sapi5')) {
            if (Test-Path (Join-Path $c 'x64\NaturalVoiceSAPIAdapter.dll')) { $AdapterPath = $c; break }
        }
        if (-not $AdapterPath) {
            Write-Host 'ERROR: no se encontro la carpeta del adapter. Usa -AdapterPath.' -ForegroundColor Red
            exit 1
        }
    }
    Write-Host 'Se necesitan privilegios de administrador.' -ForegroundColor Yellow
    Write-Host 'Aprueba la ventana de UAC (Control de cuentas de usuario).' -ForegroundColor Yellow
    Write-Host ("Adapter: " + $AdapterPath)
    $argLine = '-NoProfile -ExecutionPolicy Bypass -File "{0}" -AdapterPath "{1}" -ReportDir "{2}" -Elevated' -f `
        $PSCommandPath, $AdapterPath, $ReportDir
    try {
        $p = Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $argLine -PassThru
        $p.WaitForExit()
    } catch {
        Write-Host ('No se pudo elevar (UAC cancelado?): ' + $_.Exception.Message) -ForegroundColor Red
        exit 1
    }
    Write-Host ''
    if (Test-Path $reportFile) { Get-Content $reportFile -Raw }
    else { Write-Host 'No se genero reporte. Puede que UAC se haya cancelado.' -ForegroundColor Red }
    exit 0
}

Write-Host 'Ejecutando como administrador.' -ForegroundColor Green
Write-Host ("Adapter: " + $AdapterPath)
Write-Host ''

$result = [ordered]@{
    timestamp   = (Get-Date).ToString('s')
    adapterPath = $AdapterPath
    patches     = @()
    regsvr32    = @()
    tokenEnum   = $null
    oneCore     = @()
    voiceCount  = 0
    targets     = @()
}

if (-not (Test-Path $AdapterPath)) {
    Write-Host ('ERROR: no existe ' + $AdapterPath) -ForegroundColor Red
    $result | ConvertTo-Json -Depth 6 | Set-Content -Path $reportFile -Encoding UTF8
    exit 1
}

Write-Host '[1/4] Parcheando URL del WebSocket (host nuevo de Edge)...' -ForegroundColor Cyan
foreach ($arch in @('x64', 'x86')) {
    $dll = Join-Path $AdapterPath (Join-Path $arch 'NaturalVoiceSAPIAdapter.dll')
    $state = Set-AdapterUrl $dll
    $color = switch ($state) { 'patched' { 'Green' } 'already' { 'Gray' } default { 'Red' } }
    Write-Host ("  " + $arch + ": " + $state) -ForegroundColor $color
    $result.patches += [ordered]@{ arch = $arch; dll = $dll; state = $state }
}

Write-Host '[2/4] Re-registrando el adapter (regsvr32)...' -ForegroundColor Cyan
foreach ($arch in @('x64', 'x86')) {
    $dll = Join-Path $AdapterPath (Join-Path $arch 'NaturalVoiceSAPIAdapter.dll')
    $entry = [ordered]@{ arch = $arch; dll = $dll; exists = (Test-Path $dll); exitCode = $null }
    if ($entry.exists) {
        & regsvr32.exe /s "$dll" 2>&1 | Out-Null
        $entry.exitCode = $LASTEXITCODE
        if ($entry.exitCode -eq 0) { Write-Host ("  regsvr32 " + $arch + " -> OK") -ForegroundColor Green }
        else { Write-Host ("  regsvr32 " + $arch + " -> FALLO (exit " + $entry.exitCode + ")") -ForegroundColor Red }
    } else {
        Write-Host ("  falta DLL " + $dll) -ForegroundColor Red
    }
    $result.regsvr32 += $entry
}

$enumKey = 'HKLM:\SOFTWARE\Microsoft\Speech\Voices\TokenEnums\NaturalVoiceEnumerator'
if (Test-Path $enumKey) {
    $result.tokenEnum = (Get-ItemProperty $enumKey).CLSID
    Write-Host ('  TokenEnums\NaturalVoiceEnumerator -> ' + $result.tokenEnum) -ForegroundColor Green
} else {
    Write-Host '  TokenEnums\NaturalVoiceEnumerator NO existe' -ForegroundColor Red
}

Write-Host '[3/4] Exponiendo voz Raul al arbol SAPI Desktop...' -ForegroundColor Cyan
$oneCoreMap = @{ 'MSTTS_V110_esMX_RaulMM' = 'TTS_MS_ES-MX_RAUL_11.0' }
foreach ($src in $oneCoreMap.Keys) {
    $srcKey = "HKLM\SOFTWARE\Microsoft\Speech_OneCore\Voices\Tokens\$src"
    $dstKey = "HKLM\SOFTWARE\Microsoft\Speech\Voices\Tokens\$($oneCoreMap[$src])"
    $entry = [ordered]@{ source = $src; target = $dstKey; exitCode = $null }
    if (Test-Path ("HKLM:\SOFTWARE\Microsoft\Speech_OneCore\Voices\Tokens\$src")) {
        & reg.exe copy $srcKey $dstKey /s /f 2>&1 | Out-Null
        $entry.exitCode = $LASTEXITCODE
        if ($entry.exitCode -eq 0) { Write-Host ("  OneCore -> Desktop: " + $src) -ForegroundColor Green }
        else { Write-Host ("  FALLO copiando " + $src) -ForegroundColor Red }
    } else {
        Write-Host ("  no existe OneCore token " + $src) -ForegroundColor Yellow
    }
    $result.oneCore += $entry
}

Write-Host '[4/4] Verificando voces SAPI...' -ForegroundColor Cyan
$v = New-Object -ComObject SAPI.SpVoice
$voices = $v.GetVoices()
$result.voiceCount = $voices.Count
$targets = @(
    [pscustomobject]@{ alias = '1';  match = 'Sabina Desktop' },
    [pscustomobject]@{ alias = '3';  match = 'Microsoft Raul' },
    [pscustomobject]@{ alias = '21'; match = 'Alvaro Online' },
    [pscustomobject]@{ alias = '22'; match = 'Elvira Online' },
    [pscustomobject]@{ alias = '23'; match = 'Ximena Online' },
    [pscustomobject]@{ alias = '24'; match = 'Dalia Online' },
    [pscustomobject]@{ alias = '25'; match = 'Jorge Online' }
)
foreach ($t in $targets) {
    $idx = -1; $desc = ''
    for ($i = 0; $i -lt $voices.Count; $i++) {
        $d = $voices.Item($i).GetDescription()
        if ($d -like ("*" + $t.match + "*")) { $idx = $i; $desc = $d; break }
    }
    $result.targets += [ordered]@{ alias = $t.alias; match = $t.match; index = $idx; desc = $desc }
    $color = if ($idx -ge 0) { 'Green' } else { 'Red' }
    Write-Host ("  [" + $t.alias + "] idx=" + $idx.ToString().PadLeft(3) + " | " + $desc) -ForegroundColor $color
}

$result | ConvertTo-Json -Depth 6 | Set-Content -Path $reportFile -Encoding UTF8
$found = ($result.targets | Where-Object { $_.index -ge 0 }).Count
Write-Host ''
Write-Host ("Voces SAPI totales: " + $result.voiceCount) -ForegroundColor Cyan
Write-Host ("Voces objetivo encontradas: " + $found + "/" + $result.targets.Count) -ForegroundColor Cyan
Write-Host ("Reporte: " + $reportFile) -ForegroundColor Cyan
Write-Host ''
Write-Host 'Siguiente paso: prueba el audio con ..\tests\02-Test-Voices.ps1 -Play' -ForegroundColor Yellow
