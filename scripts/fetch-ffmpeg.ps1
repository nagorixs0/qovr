# Downloads the LGPL FFmpeg sidecar used by File > Export.
#
# The binaries are intentionally not committed. QOVR shells out to them; they
# are never linked into the app. Re-run this script after a clean clone.
#
#   powershell -ExecutionPolicy Bypass -File scripts/fetch-ffmpeg.ps1

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$dir = Join-Path $root "sidecars"
$ffmpeg = Join-Path $dir "ffmpeg.exe"
$ffprobe = Join-Path $dir "ffprobe.exe"

New-Item -ItemType Directory -Force -Path $dir | Out-Null

if ((Test-Path $ffmpeg) -and (Test-Path $ffprobe)) {
  Write-Host "FFmpeg sidecar already present in $dir"
} else {
  $zip = Join-Path $dir "ffmpeg-lgpl.zip"
  $url = "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-lgpl.zip"

  Write-Host "Downloading LGPL FFmpeg build..."
  Invoke-WebRequest -Uri $url -OutFile $zip
  Write-Host "Extracting..."
  Expand-Archive -Path $zip -DestinationPath $dir -Force

  $foundFfmpeg = Get-ChildItem $dir -Recurse -Filter ffmpeg.exe | Select-Object -First 1
  $foundFfprobe = Get-ChildItem $dir -Recurse -Filter ffprobe.exe | Select-Object -First 1
  if (-not $foundFfmpeg -or -not $foundFfprobe) {
    throw "The downloaded archive did not contain ffmpeg.exe/ffprobe.exe."
  }

  Copy-Item $foundFfmpeg.FullName $ffmpeg -Force
  Copy-Item $foundFfprobe.FullName $ffprobe -Force

  # Keep the license text with the binaries: the sidecar is LGPL, the app is MIT.
  $foundLicense = Get-ChildItem $dir -Recurse -Filter LICENSE.txt | Select-Object -First 1
  if ($foundLicense) {
    Copy-Item $foundLicense.FullName (Join-Path $dir "FFMPEG-LICENSE.txt") -Force
  }

  Write-Host "Installed sidecar binaries into $dir"
}

& $ffmpeg -hide_banner -version | Select-Object -First 1
