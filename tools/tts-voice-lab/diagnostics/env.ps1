$ErrorActionPreference = 'SilentlyContinue'
function Section($t) { Write-Output ""; Write-Output ("===== " + $t + " =====") }

Section "Version de los binarios instalados"
foreach ($f in @('E:\Sapi5\Installer.exe','E:\Sapi5\x64\NaturalVoiceSAPIAdapter.dll','E:\Sapi5\x64\TtsApplication.exe','E:\Sapi5\x86\NaturalVoiceSAPIAdapter.dll')) {
  if (Test-Path $f) {
    $vi = (Get-Item $f).VersionInfo
    Write-Output ($f + '  ->  FileVersion=' + $vi.FileVersion + '  ProductVersion=' + $vi.ProductVersion + '  Company=' + $vi.CompanyName)
  }
}

Section "Privilegios / elevacion"
$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$pr = New-Object Security.Principal.WindowsPrincipal($id)
Write-Output ("Usuario: " + $id.Name)
Write-Output ("EsAdmin: " + $pr.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))
Write-Output "--- whoami /groups (nivel integridad) ---"
whoami /groups 2>&1 | Select-String -Pattern "S-1-16-|Mandatory|Obligatorio" | Out-String

Section "Internet (GitHub API releases/latest)"
try {
  $r = Invoke-RestMethod -Uri 'https://api.github.com/repos/gexgd0419/NaturalVoiceSAPIAdapter/releases/latest' -Headers @{ 'User-Agent' = 'opencode' } -TimeoutSec 30
  Write-Output ("Tag: " + $r.tag_name)
  Write-Output ("Name: " + $r.name)
  foreach ($a in $r.assets) { Write-Output ("  asset: " + $a.name + "  (" + [math]::Round($a.size/1MB,2) + " MB)  " + $a.browser_download_url) }
} catch { Write-Output ("ERROR internet: " + $_.Exception.Message) }

Section "FIN"
