# Crea lo ZIP da caricare sul Chrome Web Store includendo SOLO i file dell'estensione
# (esclude documentazione, script di build e file di sviluppo).
# Uso:  powershell -ExecutionPolicy Bypass -File .\build-zip.ps1

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$manifest = Get-Content (Join-Path $root 'manifest.json') -Raw | ConvertFrom-Json
$version = $manifest.version

$include = @(
  'manifest.json',
  'privacy.html',
  'background',
  'content',
  'icons',
  'options',
  'popup',
  'scripts'
)

$distDir = Join-Path $root 'dist'
$staging = Join-Path $distDir 'staging'
$zipPath = Join-Path $distDir "youtube-music-classifier-v$version.zip"

if (Test-Path $staging) { Remove-Item $staging -Recurse -Force }
New-Item -ItemType Directory -Force -Path $staging | Out-Null

foreach ($item in $include) {
  $src = Join-Path $root $item
  if (-not (Test-Path $src)) { throw "File mancante: $item" }
  Copy-Item $src -Destination $staging -Recurse -Force
}

if (Test-Path $zipPath) { Remove-Item $zipPath -Force }

# Non si usa Compress-Archive: in Windows PowerShell 5.1 salva i percorsi con "\",
# che il Chrome Web Store può rifiutare. Qui le voci usano sempre "/".
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::Open($zipPath, 'Create')
try {
  Get-ChildItem $staging -Recurse -File | ForEach-Object {
    $entryName = $_.FullName.Substring($staging.Length + 1) -replace '\\', '/'
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $entryName, 'Optimal') | Out-Null
  }
} finally {
  $zip.Dispose()
}
Remove-Item $staging -Recurse -Force

Write-Host "Pacchetto creato: $zipPath"
