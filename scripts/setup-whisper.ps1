# Downloads the local Whisper server that Skycomtec Assistant dictates with:
# whisper.cpp, a model and FFmpeg, into %USERPROFILE%\Skycomtec\whisper-server.
# Run it again at any time; files that are already there are kept.
param(
  [string]$TargetDir = (Join-Path $env:USERPROFILE 'Skycomtec\whisper-server'),
  [string]$Model = 'small.en',
  [string]$Log = (Join-Path $env:USERPROFILE 'Skycomtec\logs\whisper-setup.log')
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
New-Item -ItemType Directory -Force -Path (Split-Path $Log), $TargetDir, "$TargetDir\bin", "$TargetDir\models", "$TargetDir\ffmpeg\bin" | Out-Null
Start-Transcript -Path $Log -Force | Out-Null

try {
  # 1. whisper.cpp for Windows x64. The newest tags carry no files, so walk
  #    back through the recent ones until a build is found.
  Write-Host 'Looking for the newest whisper.cpp Windows build.'
  $assetUrl = $null
  $releases = Invoke-RestMethod -Uri 'https://api.github.com/repos/ggml-org/whisper.cpp/releases?per_page=10' -Headers @{ 'User-Agent' = 'skycomtec-setup' }
  foreach ($release in $releases) {
    $asset = $release.assets | Where-Object { $_.name -eq 'whisper-bin-x64.zip' } | Select-Object -First 1
    if ($asset) { $assetUrl = $asset.browser_download_url; break }
  }
  if (-not $assetUrl) { throw 'No whisper-bin-x64.zip in the recent whisper.cpp releases.' }

  $zip = Join-Path $env:TEMP 'whisper-bin-x64.zip'
  Write-Host "Downloading $assetUrl"
  Invoke-WebRequest -Uri $assetUrl -OutFile $zip -UseBasicParsing
  $unzipped = Join-Path $env:TEMP 'whisper-bin-x64'
  if (Test-Path $unzipped) { Remove-Item -Recurse -Force $unzipped }
  Expand-Archive -Path $zip -DestinationPath $unzipped -Force
  # The zip keeps the files in a subfolder; copy every program and library.
  Get-ChildItem -Path $unzipped -Recurse -Include *.exe, *.dll | Copy-Item -Destination "$TargetDir\bin" -Force
  if (-not (Test-Path "$TargetDir\bin\whisper-server.exe")) { throw 'whisper-server.exe was not in the download.' }

  # 2. The speech model.
  $modelFile = Join-Path $TargetDir "models\ggml-$Model.bin"
  if (-not (Test-Path $modelFile)) {
    Write-Host "Downloading the $Model model to $modelFile"
    Invoke-WebRequest -Uri "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-$Model.bin" -OutFile $modelFile -UseBasicParsing
  }

  # 3. FFmpeg, so the server can read the WebM audio that the app records.
  if (-not (Test-Path "$TargetDir\ffmpeg\bin\ffmpeg.exe")) {
    Write-Host 'Downloading FFmpeg'
    $ffZip = Join-Path $env:TEMP 'ffmpeg-win64.zip'
    $ffDir = Join-Path $env:TEMP 'ffmpeg-win64'
    Invoke-WebRequest -Uri 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip' -OutFile $ffZip -UseBasicParsing
    if (Test-Path $ffDir) { Remove-Item -Recurse -Force $ffDir }
    Expand-Archive -Path $ffZip -DestinationPath $ffDir -Force
    $ff = Get-ChildItem -Path $ffDir -Recurse -Filter ffmpeg.exe | Select-Object -First 1
    if (-not $ff) { throw 'ffmpeg.exe was not in the download.' }
    Copy-Item -Path "$($ff.DirectoryName)\*" -Destination "$TargetDir\ffmpeg\bin" -Force
  }

  # 4. The start scripts, the same three files the README describes.
  $start = @'
@echo off
rem Starts the local Whisper server that the Skycomtec Assistant dictation uses.
rem Keep this window open while you dictate. Close it to stop the server.
setlocal
set HERE=%~dp0
set PATH=%HERE%ffmpeg\bin;%PATH%
"%HERE%bin\whisper-server.exe" -m "%HERE%models\ggml-small.en.bin" --host 127.0.0.1 --port 8080 --inference-path /v1/audio/transcriptions --convert
'@
  # The start script names the exact model file that was downloaded.
  $start = $start -replace 'ggml-small\.en\.bin', "ggml-$Model.bin"
  Set-Content -Path "$TargetDir\start-whisper.cmd" -Value $start -Encoding ASCII

  $hidden = @'
@echo off
rem Starts the Whisper server with no window, for the login shortcut.
rem Output goes to whisper-server.log next to this file.
call "%~dp0start-whisper.cmd" > "%~dp0whisper-server.log" 2>&1
'@
  Set-Content -Path "$TargetDir\start-whisper-hidden.cmd" -Value $hidden -Encoding ASCII

  $vbs = @'
' Starts the local Whisper server at login with no console window.
Set shell = CreateObject("WScript.Shell")
home = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
shell.Run "cmd.exe /c """ & home & "\start-whisper-hidden.cmd""", 0, False
'@
  Set-Content -Path "$TargetDir\start-whisper-at-login.vbs" -Value $vbs -Encoding ASCII

  Write-Host "Setup finished. The server is in $TargetDir"
  Write-Host 'Press Start server in Settings, then Test server.'
}
catch {
  Write-Host "Setup failed: $($_.Exception.Message)"
}
finally {
  Stop-Transcript | Out-Null
}
