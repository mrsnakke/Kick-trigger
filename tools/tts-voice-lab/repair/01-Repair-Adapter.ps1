# ============================================================
#  TTS Voice Lab - Reparacion del NaturalVoiceSAPIAdapter
#  Re-registra el adapter (regsvr32) para que SAPI vuelva a ver
#  las voces neuronales. Se auto-eleva pidiendo UAC.
#
#  Uso:
#    powershell -ExecutionPolicy Bypass -File .\01-Repair-Adapter.ps1
#    powershell -ExecutionPolicy Bypass -File .\01-Repair-Adapter.ps1 -AdapterPath "E:\Sapi5"
# ============================================================
[CmdletBinding()]
param(
    [string]$AdapterPath,
    [string]$ReportDir,
    [switch]$Elevated
)

$ErrorActionPreference = 'Stop'

if (-not $ReportDir) {
    $ReportDir = Join-Path (Split-Path -Parent $PSScriptRoot) 'reports'
}
New-Item -ItemType Directory -Force -Path $ReportDir | Out-Null
$reportFile = Join-Path $ReportDir 'repair-report.json'

function Test-IsAdmin {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole(
        [Security.Principal.WindowsBuiltInRole]::Administrator)
}

# Autodeteccion de la carpeta del adapter si no se indica
if (-not $AdapterPath) {
    $candidates = @('E:\Sapi5_v029', 'E:\Sapi5', 'C:\Sapi5')
    foreach ($c in $candidates) {
        if (Test-Path (Join-Path $c 'x64\NaturalVoiceSAPIAdapter.dll')) { $AdapterPath = $c; break }
    }
}

# ------------------------------------------------------------
#  Fase 1 (usuario normal): reintentar elevado
# ------------------------------------------------------------
if (-not (Test-IsAdmin)) {
    if (-not $AdapterPath) {
        Write-Host 'ERROR: no se encontro la carpeta del adapter. Usa -AdapterPath.' -ForegroundColor Red
        exit 1
    }
    Write-Host 'Se necesitan privilegios de administrador.' -ForegroundColor Yellow
    Write-Host 'Aparecera una ventana de UAC (Control de cuentas de usuario). Apruebala.' -ForegroundColor Yellow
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
    if (Test-Path $reportFile) {
        Write-Host '===== Reporte de reparacion =====' -ForegroundColor Cyan
        Get-Content $reportFile -Raw
    } else {
        Write-Host 'No se genero reporte. Puede que UAC se haya cancelado.' -ForegroundColor Red
    }
    exit 0
}

# ------------------------------------------------------------
#  Fase 2 (elevado): registrar y verificar
# ------------------------------------------------------------
Write-Host 'Ejecutando como administrador.' -ForegroundColor Green

$result = [ordered]@{
    timestamp   = (Get-Date).ToString('s')
    adapterPath = $AdapterPath
    isAdmin     = $true
    regsvr32    = @()
    tokenEnum   = $null
    voiceCount  = 0
    voices      = @()
}

if (-not (Test-Path $AdapterPath)) {
    Write-Host ('ERROR: no existe ' + $AdapterPath) -ForegroundColor Red
    $result | ConvertTo-Json -Depth 6 | Set-Content -Path $reportFile -Encoding UTF8
    exit 1
}

foreach ($arch in @('x64', 'x86')) {
    $dll = Join-Path $AdapterPath (Join-Path $arch 'NaturalVoiceSAPIAdapter.dll')
    $entry = [ordered]@{ arch = $arch; dll = $dll; exists = (Test-Path $dll); exitCode = $null; output = '' }
    if ($entry.exists) {
        $out = & regsvr32.exe /s "$dll" 2>&1 | Out-String
        $entry.exitCode = $LASTEXITCODE
        $entry.output = ($out).Trim()
        if ($entry.exitCode -eq 0) {
            Write-Host ("  regsvr32 " + $arch + " -> OK") -ForegroundColor Green
        } else {
            Write-Host ("  regsvr32 " + $arch + " -> FALLO (exit " + $entry.exitCode + ")") -ForegroundColor Red
        }
    } else {
        Write-Host ("  falta DLL " + $dll) -ForegroundColor Red
    }
    $result.regsvr32 += $entry
}

# Verificar clave del enumerador SAPI
$enumKey = 'HKLM:\SOFTWARE\Microsoft\Speech\Voices\TokenEnums\NaturalVoiceEnumerator'
if (Test-Path $enumKey) {
    $result.tokenEnum = (Get-ItemProperty $enumKey).CLSID
    Write-Host ('  TokenEnums\NaturalVoiceEnumerator -> ' + $result.tokenEnum) -ForegroundColor Green
} else {
    Write-Host '  TokenEnums\NaturalVoiceEnumerator NO existe' -ForegroundColor Red
}

# ------------------------------------------------------------
#  Exponer voces OneCore (Raul) a SAPI Desktop.
#  Raul comparte CLSID con Sabina Desktop ({179F3D56-...}),
#  solo falta su token en el arbol SAPI Desktop.
# ------------------------------------------------------------
$result.oneCoreTokens = @()
$oneCoreMap = @{
    'MSTTS_V110_esMX_RaulMM' = 'TTS_MS_ES-MX_RAUL_11.0'
}
foreach ($src in $oneCoreMap.Keys) {
    $srcKey = "HKLM\SOFTWARE\Microsoft\Speech_OneCore\Voices\Tokens\$src"
    $dstKey = "HKLM\SOFTWARE\Microsoft\Speech\Voices\Tokens\$($oneCoreMap[$src])"
    $entry = [ordered]@{ source = $src; target = $dstKey; exitCode = $null }
    if (Test-Path ("HKLM:\SOFTWARE\Microsoft\Speech_OneCore\Voices\Tokens\$src")) {
        $out = & reg.exe copy $srcKey $dstKey /s /f 2>&1 | Out-String
        $entry.exitCode = $LASTEXITCODE
        $entry.output = ($out).Trim()
        if ($entry.exitCode -eq 0) {
            Write-Host ("  OneCore -> Desktop: " + $src + "  =>  " + $dstKey) -ForegroundColor Green
        } else {
            Write-Host ("  FALLO copiando " + $src + " (exit " + $entry.exitCode + ")") -ForegroundColor Red
        }
    } else {
        Write-Host ("  no existe OneCore token " + $src) -ForegroundColor Yellow
    }
    $result.oneCoreTokens += $entry
}

# Enumerar voces SAPI (proceso 64-bit)
$v = New-Object -ComObject SAPI.SpVoice
$voices = $v.GetVoices()
$result.voiceCount = $voices.Count
for ($i = 0; $i -lt $voices.Count; $i++) {
    $result.voices += [ordered]@{ index = $i; name = $voices.Item($i).GetDescription() }
    Write-Host ("  " + $i.ToString().PadLeft(3) + " | " + $voices.Item($i).GetDescription())
}

$result | ConvertTo-Json -Depth 6 | Set-Content -Path $reportFile -Encoding UTF8
Write-Host ''
Write-Host ("Total voces SAPI ahora: " + $result.voiceCount)
Write-Host ("Reporte: " + $reportFile) -ForegroundColor Cyan
