# Encode the Playwright-recorded demo (webm) to H.264 MP4 using the ffmpeg bundled with the imageio-ffmpeg wheel.
$root = Split-Path -Parent $PSScriptRoot
$ff = & "$root\.venv\Scripts\python.exe" -c "import imageio_ffmpeg;print(imageio_ffmpeg.get_ffmpeg_exe())"
$in = Join-Path $root 'videos\final-demo\raw\demo-latest.webm'
$out = Join-Path $root 'videos\final-demo\RouteSphere_Project_Demo.mp4'
& $ff -y -hide_banner -loglevel error -i $in -c:v libx264 -preset medium -crf 24 -pix_fmt yuv420p -movflags +faststart -r 25 $out
if ($LASTEXITCODE -ne 0) { throw 'encode failed' }
$info = & $ff -hide_banner -i $out 2>&1 | Select-String 'Duration'
"{0}  ({1:N1} MB)" -f $info.ToString().Trim(), ((Get-Item $out).Length / 1MB)
