use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

static EXPORT_CHILD: OnceLock<Mutex<Option<std::process::Child>>> = OnceLock::new();
fn child_slot() -> &'static Mutex<Option<std::process::Child>> {
    EXPORT_CHILD.get_or_init(|| Mutex::new(None))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSegment {
    /// Absolute source path. Null/empty means a gap (black video).
    pub path: Option<String>,
    /// Seconds into the source where this segment starts.
    pub in_point: f64,
    /// Duration in seconds.
    pub duration: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportAudioClip {
    pub path: String,
    pub in_point: f64,
    pub duration: f64,
    /// Seconds from the start of the export range where the clip begins.
    pub delay: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPlan {
    pub output_path: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub segments: Vec<ExportSegment>,
    #[serde(default)]
    pub audio: Vec<ExportAudioClip>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ExportProgress {
    job_id: String,
    phase: String,
    progress: f64,
    out_time_sec: f64,
    fps: f64,
    speed: String,
    message: String,
}

fn emit(app: &AppHandle, payload: ExportProgress) {
    let _ = app.emit("export-progress", payload);
}

fn now_id() -> String {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!("export-{ms}")
}

fn sidecar_dir(app: Option<&AppHandle>) -> PathBuf {
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let mut candidates = vec![
        cwd.join("sidecars"),
        cwd.join("..").join("sidecars"),
        cwd.join("..").join("..").join("sidecars"),
        cwd.join("..").join("..").join("..").join("sidecars"),
    ];
    // Installed app: Tauri copies bundled resources under the resource dir.
    if let Some(app) = app {
        if let Ok(resources) = app.path().resource_dir() {
            candidates.push(resources.join("sidecars"));
            candidates.push(resources.clone());
            candidates.push(resources.join("resources").join("sidecars"));
            candidates.push(resources.join("resources"));
        }
    }
    // Packaged/dev app: sidecars dropped next to the executable, or in a
    // `sidecars` / `resources` folder beside it.
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("sidecars"));
            candidates.push(dir.join("resources").join("sidecars"));
            candidates.push(dir.join("resources"));
        }
    }
    for c in candidates {
        if c.join("ffmpeg.exe").exists() {
            return c;
        }
    }
    cwd.join("sidecars")
}

fn ffmpeg_path(app: Option<&AppHandle>) -> PathBuf {
    let p = sidecar_dir(app).join("ffmpeg.exe");
    if p.exists() {
        p
    } else {
        PathBuf::from("ffmpeg.exe")
    }
}

fn ffprobe_path(app: Option<&AppHandle>) -> PathBuf {
    let p = sidecar_dir(app).join("ffprobe.exe");
    if p.exists() {
        p
    } else {
        PathBuf::from("ffprobe.exe")
    }
}

#[cfg(target_os = "windows")]
fn no_window(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(target_os = "windows"))]
fn no_window(_cmd: &mut Command) {}

fn has_audio(app: Option<&AppHandle>, path: &str) -> bool {
    let probe = ffprobe_path(app);
    let mut cmd = Command::new(probe);
    cmd.args([
        "-v",
        "error",
        "-select_streams",
        "a",
        "-show_entries",
        "stream=index",
        "-of",
        "csv=p=0",
        path,
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::null());
    no_window(&mut cmd);
    match cmd.output() {
        Ok(o) => !String::from_utf8_lossy(&o.stdout).trim().is_empty(),
        Err(_) => false,
    }
}

fn parse_kv(line: &str) -> Option<(String, String)> {
    let (k, v) = line.split_once('=')?;
    Some((k.trim().to_string(), v.trim().to_string()))
}

fn parse_out_time_us(value: &str) -> Option<f64> {
    let us: f64 = value.parse().ok()?;
    if us < 0.0 {
        return None;
    }
    Some(us / 1_000_000.0)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FfmpegInfo {
    pub path: String,
    pub version: String,
    pub ok: bool,
}

#[tauri::command]
pub fn probe_ffmpeg(app: AppHandle) -> Result<FfmpegInfo, String> {
    let path = ffmpeg_path(Some(&app));
    let mut cmd = Command::new(&path);
    cmd.args(["-hide_banner", "-version"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    no_window(&mut cmd);
    let out = cmd
        .output()
        .map_err(|e| format!("Failed to run ffmpeg at {}: {e}", path.display()))?;
    let text = String::from_utf8_lossy(&out.stdout);
    let version = text.lines().next().unwrap_or("unknown").to_string();
    Ok(FfmpegInfo {
        path: path.to_string_lossy().into_owned(),
        version,
        ok: out.status.success(),
    })
}

#[tauri::command]
pub async fn cancel_export() -> Result<bool, String> {
    let mut slot = child_slot()
        .lock()
        .map_err(|_| "export lock poisoned".to_string())?;
    if let Some(mut child) = slot.take() {
        let _ = child.kill();
        let _ = child.wait();
        return Ok(true);
    }
    Ok(false)
}

/// Dedupe `-i` arguments so a timeline that cuts the same source many times
/// only opens that file once.
struct InputList {
    paths: Vec<String>,
    index: HashMap<String, usize>,
}

impl InputList {
    fn new() -> Self {
        Self {
            paths: Vec::new(),
            index: HashMap::new(),
        }
    }

    fn add(&mut self, path: &str) -> usize {
        if let Some(existing) = self.index.get(path) {
            return *existing;
        }
        let next = self.paths.len();
        self.paths.push(path.to_string());
        self.index.insert(path.to_string(), next);
        next
    }
}

#[tauri::command]
pub async fn export_video(app: AppHandle, plan: ExportPlan) -> Result<String, String> {
    // Encoding is a long blocking job: keep it off the async runtime workers so
    // `cancel_export` can still be invoked while a render is running.
    tauri::async_runtime::spawn_blocking(move || run_export(app, plan))
        .await
        .map_err(|error| format!("Export task failed: {error}"))?
}

fn run_export(app: AppHandle, plan: ExportPlan) -> Result<String, String> {
    let job_id = now_id();
    let ffmpeg = ffmpeg_path(Some(&app));

    if plan.segments.is_empty() {
        return Err("Nothing to export: no segments in range".to_string());
    }

    for seg in &plan.segments {
        if let Some(path) = seg.path.as_ref().filter(|p| !p.is_empty()) {
            if !PathBuf::from(path).exists() {
                return Err(format!(
                    "Source media is missing on disk: {path}. Re-link the clip before exporting."
                ));
            }
        }
    }
    for clip in &plan.audio {
        if !clip.path.is_empty() && !PathBuf::from(&clip.path).exists() {
            return Err(format!(
                "Audio source is missing on disk: {}. Re-link the clip before exporting.",
                clip.path
            ));
        }
    }

    let total_duration: f64 = plan.segments.iter().map(|s| s.duration.max(0.0)).sum();
    let total_duration = if total_duration > 0.01 {
        total_duration
    } else {
        0.1
    };

    emit(
        &app,
        ExportProgress {
            job_id: job_id.clone(),
            phase: "starting".into(),
            progress: 0.0,
            out_time_sec: 0.0,
            fps: 0.0,
            speed: "".into(),
            message: "Preparing export…".into(),
        },
    );

    // Skip audio clips whose source has no audio stream instead of failing the job.
    let mut audio_cache: HashMap<String, bool> = HashMap::new();
    let mut audio: Vec<&ExportAudioClip> = Vec::new();
    for clip in &plan.audio {
        if clip.path.is_empty() || clip.duration <= 0.0 {
            continue;
        }
        let present = *audio_cache
            .entry(clip.path.clone())
            .or_insert_with(|| has_audio(Some(&app), &clip.path));
        if present {
            audio.push(clip);
        }
    }

    let mut w = plan.width.max(2);
    let mut h = plan.height.max(2);
    if w % 2 != 0 {
        w += 1;
    }
    if h % 2 != 0 {
        h += 1;
    }
    let fps = plan.fps.max(1);

    let mut filters: Vec<String> = Vec::new();
    let mut inputs = InputList::new();
    let mut videos: Vec<String> = Vec::new();

    for (i, seg) in plan.segments.iter().enumerate() {
        let dur = seg.duration.max(0.01);
        match seg.path.as_ref().filter(|p| !p.is_empty()) {
            Some(path) => {
                let idx = inputs.add(path);
                filters.push(format!(
                    "[{idx}:v]trim=start={:.6}:duration={dur:.6},setpts=PTS-STARTPTS,scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps={fps},format=yuv420p[v{i}]",
                    seg.in_point.max(0.0)
                ));
            }
            None => {
                filters.push(format!(
                    "color=c=black:s={w}x{h}:r={fps}:d={dur:.6},format=yuv420p,setsar=1[v{i}]"
                ));
            }
        }
        videos.push(format!("[v{i}]"));
    }

    let video_out = if videos.len() == 1 {
        "[v0]".to_string()
    } else {
        filters.push(format!(
            "{}concat=n={}:v=1:a=0[vout]",
            videos.concat(),
            videos.len()
        ));
        "[vout]".to_string()
    };

    let mut audios: Vec<String> = Vec::new();
    for (i, clip) in audio.iter().enumerate() {
        let idx = inputs.add(&clip.path);
        let delay_ms = (clip.delay.max(0.0) * 1000.0).round() as u64;
        filters.push(format!(
            "[{idx}:a]atrim=start={:.6}:duration={:.6},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,adelay={delay_ms}|{delay_ms}[a{i}]",
            clip.in_point.max(0.0),
            clip.duration.max(0.01)
        ));
        audios.push(format!("[a{i}]"));
    }

    let audio_out = if audios.is_empty() {
        filters.push(format!(
            "anullsrc=r=48000:cl=stereo,atrim=duration={total_duration:.6},asetpts=PTS-STARTPTS[aout]"
        ));
        "[aout]".to_string()
    } else if audios.len() == 1 {
        filters.push(format!(
            "{}apad=whole_dur={total_duration:.6},atrim=duration={total_duration:.6},asetpts=PTS-STARTPTS[aout]",
            audios[0]
        ));
        "[aout]".to_string()
    } else {
        filters.push(format!(
            "{}amix=inputs={}:duration=longest:normalize=0,apad=whole_dur={total_duration:.6},atrim=duration={total_duration:.6},asetpts=PTS-STARTPTS[aout]",
            audios.concat(),
            audios.len()
        ));
        "[aout]".to_string()
    };

    let filter = filters.join(";");

    let output = PathBuf::from(&plan.output_path);
    if let Some(parent) = output.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let temp_output = output.with_extension("exporting.mp4");
    let _ = std::fs::remove_file(&temp_output);

    let mut args: Vec<String> = Vec::new();
    args.push("-y".into());
    args.push("-hide_banner".into());
    args.push("-loglevel".into());
    args.push("error".into());
    args.push("-progress".into());
    args.push("pipe:1".into());
    args.push("-nostats".into());
    for path in &inputs.paths {
        args.push("-i".into());
        args.push(path.clone());
    }
    args.push("-filter_complex".into());
    args.push(filter);
    args.push("-map".into());
    args.push(video_out);
    args.push("-map".into());
    args.push(audio_out);
    args.push("-c:v".into());
    args.push("libopenh264".into());
    let pixels = (w as f64) * (h as f64);
    let mbps = ((pixels * (fps as f64) * 0.08) / 1_000_000.0).clamp(4.0, 40.0);
    args.push("-b:v".into());
    args.push(format!("{}M", (mbps as u32).max(4)));
    args.push("-pix_fmt".into());
    args.push("yuv420p".into());
    args.push("-r".into());
    args.push(fps.to_string());
    args.push("-c:a".into());
    args.push("aac".into());
    args.push("-b:a".into());
    args.push("192k".into());
    args.push("-ar".into());
    args.push("48000".into());
    args.push("-movflags".into());
    args.push("+faststart".into());
    args.push(temp_output.to_string_lossy().into_owned());

    emit(
        &app,
        ExportProgress {
            job_id: job_id.clone(),
            phase: "encoding".into(),
            progress: 0.0,
            out_time_sec: 0.0,
            fps: 0.0,
            speed: "".into(),
            message: "Encoding…".into(),
        },
    );

    let mut cmd = Command::new(&ffmpeg);
    cmd.args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    no_window(&mut cmd);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start ffmpeg: {e}"))?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    {
        let mut slot = child_slot()
            .lock()
            .map_err(|_| "export lock poisoned".to_string())?;
        *slot = Some(child);
    }

    let stderr_handle = std::thread::spawn(move || {
        let mut buf = String::new();
        if let Some(err) = stderr {
            let reader = BufReader::new(err);
            for line in reader.lines().map_while(Result::ok) {
                if !buf.is_empty() {
                    buf.push('\n');
                }
                if buf.len() < 8000 {
                    buf.push_str(&line);
                }
            }
        }
        buf
    });

    let mut last_progress = 0.0f64;
    let mut last_speed = String::new();
    let mut last_fps = 0.0f64;

    if let Some(out) = stdout {
        let reader = BufReader::new(out);
        let mut cur_out_time: Option<f64> = None;
        let mut cur_speed: Option<String> = None;
        let mut cur_fps: Option<f64> = None;
        for line in reader.lines().map_while(Result::ok) {
            if let Some((k, v)) = parse_kv(&line) {
                match k.as_str() {
                    "out_time_us" => {
                        cur_out_time = parse_out_time_us(&v);
                    }
                    "out_time_ms" => {
                        if cur_out_time.is_none() {
                            cur_out_time = parse_out_time_us(&v);
                        }
                    }
                    "out_time" => {
                        if cur_out_time.is_none() {
                            let parts: Vec<&str> = v.split(':').collect();
                            if parts.len() == 3 {
                                let h: f64 = parts[0].parse().unwrap_or(0.0);
                                let m: f64 = parts[1].parse().unwrap_or(0.0);
                                let s: f64 = parts[2].parse().unwrap_or(0.0);
                                cur_out_time = Some(h * 3600.0 + m * 60.0 + s);
                            }
                        }
                    }
                    "fps" => {
                        cur_fps = v.parse().ok();
                    }
                    "speed" => {
                        cur_speed = Some(v.clone());
                    }
                    "progress" => {
                        let out_sec = cur_out_time.unwrap_or(last_progress * total_duration);
                        let prog = (out_sec / total_duration).clamp(0.0, 1.0);
                        if let Some(s) = cur_speed.take() {
                            last_speed = s;
                        }
                        if let Some(f) = cur_fps.take() {
                            if f > 0.0 {
                                last_fps = f;
                            }
                        }
                        last_progress = prog;
                        emit(
                            &app,
                            ExportProgress {
                                job_id: job_id.clone(),
                                phase: if v == "end" {
                                    "finishing".into()
                                } else {
                                    "encoding".into()
                                },
                                progress: prog,
                                out_time_sec: out_sec,
                                fps: last_fps,
                                speed: last_speed.clone(),
                                message: if v == "end" {
                                    "Finalizing file…".into()
                                } else {
                                    format!("Encoding {:.0}%", prog * 100.0)
                                },
                            },
                        );
                        cur_out_time = None;
                    }
                    _ => {}
                }
            }
        }
    }

    let status = {
        let mut slot = child_slot()
            .lock()
            .map_err(|_| "export lock poisoned".to_string())?;
        if let Some(mut child) = slot.take() {
            Some(child.wait().map_err(|e| e.to_string())?)
        } else {
            None
        }
    };
    let stderr_text = stderr_handle.join().unwrap_or_default();

    match status {
        Some(s) if s.success() => {
            // Windows rename refuses to overwrite an existing file.
            if output.exists() {
                std::fs::remove_file(&output).map_err(|e| {
                    format!(
                        "Export finished but the destination could not be replaced ({}): {e}",
                        output.display()
                    )
                })?;
            }
            std::fs::rename(&temp_output, &output)
                .map_err(|e| format!("Export wrote temp file but rename failed: {e}"))?;
            emit(
                &app,
                ExportProgress {
                    job_id: job_id.clone(),
                    phase: "done".into(),
                    progress: 1.0,
                    out_time_sec: total_duration,
                    fps: last_fps,
                    speed: last_speed.clone(),
                    message: format!("Exported to {}", output.display()),
                },
            );
            Ok(output.to_string_lossy().into_owned())
        }
        Some(_) => {
            let _ = std::fs::remove_file(&temp_output);
            let msg = if stderr_text.trim().is_empty() {
                "FFmpeg export failed".to_string()
            } else {
                let last = stderr_text
                    .lines()
                    .rev()
                    .find(|l| !l.trim().is_empty())
                    .unwrap_or("unknown error");
                format!("FFmpeg export failed: {last}")
            };
            emit(
                &app,
                ExportProgress {
                    job_id: job_id.clone(),
                    phase: "error".into(),
                    progress: last_progress,
                    out_time_sec: last_progress * total_duration,
                    fps: last_fps,
                    speed: last_speed.clone(),
                    message: msg.clone(),
                },
            );
            Err(msg)
        }
        None => {
            let _ = std::fs::remove_file(&temp_output);
            emit(
                &app,
                ExportProgress {
                    job_id: job_id.clone(),
                    phase: "cancelled".into(),
                    progress: last_progress,
                    out_time_sec: last_progress * total_duration,
                    fps: last_fps,
                    speed: last_speed.clone(),
                    message: "Export cancelled".into(),
                },
            );
            Err("Export cancelled".to_string())
        }
    }
}
