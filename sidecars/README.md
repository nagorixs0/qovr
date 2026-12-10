# Sidecars

QOVR shells out to FFmpeg for export. The binaries are **not** committed
(`*.exe`/`*.zip` are gitignored) to keep the repository small.

## Install

```powershell
powershell -ExecutionPolicy Bypass -File scripts/fetch-ffmpeg.ps1
```

This downloads the latest **LGPL** Windows build from
[BtbN/FFmpeg-Builds](https://github.com/BtbN/FFmpeg-Builds) and copies
`ffmpeg.exe` + `ffprobe.exe` here, along with `FFMPEG-LICENSE.txt`.

`apps/desktop/src-tauri/tauri.conf.json` bundles those three files under
`sidecars/` as Tauri resources, so release builds export out of the box. The
fetch step must run before `pnpm tauri build`.

## Licensing

QOVR is MIT; the sidecar is a separate LGPL program. The default build contains
no GPL components (no x264). When distributing an installer, ship the FFmpeg
license text and a source offer alongside these binaries.
