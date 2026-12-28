use super::*;
use api::{User, auth, media};
use futures_util::{StreamExt, stream::unfold};
use std::{
    process::{Child, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    thread,
};
use tower::ServiceExt;

pub struct Session {
    pub user: i64,
    id: i64,
    info: V,
    last: Instant,
    dir: Option<PathBuf>,
    child: Option<Child>,
    fallback: Option<Retry>,
    active: Arc<AtomicBool>,
}
impl Drop for Session {
    fn drop(&mut self) {
        self.active.store(false, Ordering::Release);
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        if let Some(dir) = self.dir.take() {
            let _ = fs::remove_dir_all(dir);
        }
    }
}
struct Retry {
    path: PathBuf,
    request: V,
    media: V,
    config: Settings,
}
fn check_encoder(sid: &str, s: &mut Session) {
    let Some(child) = &mut s.child else { return };
    let Ok(Some(status)) = child.try_wait() else {
        return;
    };
    s.child = None;
    if let Some(retry) = s.fallback.take()
        && !status.success()
    {
        eprintln!(
            "FFmpeg {} exited {status}, retrying with software",
            s.info["mode"]
        );
        if let Err(e) = transcode(
            &retry.path,
            &retry.request,
            &retry.media,
            s,
            sid,
            &retry.config,
        ) {
            eprintln!("Software retry failed: {}", e.1);
        }
    }
}
pub fn reaper(app: App) {
    thread::spawn(move || {
        loop {
            thread::sleep(Duration::from_secs(1));
            let timeout = db()
                .and_then(|c| Settings::read(&c))
                .map_or(45, |s| s.timeout);
            app.sessions.lock().unwrap().retain(|sid, s| {
                check_encoder(sid, s);
                s.last.elapsed().as_secs() < timeout
            });
        }
    });
}
fn direct_stream(v: &V, m: &V) -> bool {
    v["quality"] == "original" && v["burnSub"].is_null() && m["codec"] == "h264"
}
#[test]
fn stream_eligibility() {
    let m = json!({"codec":"h264"});
    let request = json!({"quality":"original"});
    assert!(direct_stream(&request, &m));
    assert!(!direct_stream(&request, &json!({"codec":"hevc"})));
    assert!(!direct_stream(
        &json!({"quality":"original","burnSub":0}),
        &m
    ));
    assert!(!direct_stream(&json!({"quality":"720p"}), &m));
}
fn transcode(p: &Path, v: &V, m: &V, s: &mut Session, sid: &str, config: &Settings) -> Result<()> {
    s.info["fallback"] = json!(s.dir.is_some());
    let copy = s.dir.is_none() && direct_stream(v, m);
    s.info["mode"] = json!(if copy { "Direct Stream" } else { "HLS" });
    if !copy {
        s.info["encoder"] = json!(match config.hardware.as_str() {
            "nvenc" => "NVENC",
            "qsv" => "QSV",
            "vaapi" => "VAAPI",
            _ => "CPU",
        });
    }
    let (height, rate) = match strval(&v["quality"]) {
        "1080p" => (1080, 6000),
        "720p" => (720, 3000),
        "480p" => (480, 1200),
        "original" => (0, 9000),
        _ => return Err(bad("画质无效")),
    };
    let dir = PathBuf::from("/transcode/vplayw").join(sid);
    if s.dir.is_none() {
        fs::create_dir(&dir)?;
    }
    s.dir = Some(dir.clone());
    let audio = num(&v["audio"]);
    if audio < 0 || audio >= m["audio"].as_array().map_or(0, Vec::len).max(1) as i64 {
        return Err(bad("音轨不存在"));
    }
    let start = v["offset"].as_f64().unwrap_or_default().max(0.);
    let mut cmd = Command::new("ffmpeg");
    if !copy && config.hardware == "nvenc" && matches!(strval(&m["codec"]), "hevc" | "h264") {
        cmd.args(["-hwaccel", "cuda"]);
    }
    cmd.current_dir(&dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .args([
            "-nostdin",
            "-v",
            "error",
            "-ss",
            &start.to_string(),
            "-protocol_whitelist",
            "file",
            "-format_whitelist",
            scan::FORMATS,
            "-i",
        ])
        .arg(p);
    let video = m["videoIndex"]
        .as_u64()
        .map_or_else(|| "0:V:0".to_owned(), |idx| format!("0:{idx}"));
    if copy {
        cmd.args(["-map", &video, "-c:v", "copy"]);
    } else {
        let scale = if height == 0 {
            "scale=trunc(iw/2)*2:trunc(ih/2)*2".to_owned()
        } else {
            format!("scale=-2:trunc(min(ih\\,{height})/2)*2")
        };
        let scale = if config.hardware == "vaapi" {
            cmd.args(["-vaapi_device", "/dev/dri/renderD128"]);
            format!("{scale},format=nv12,hwupload")
        } else {
            format!("{scale},format=yuv420p")
        };
        if !v["burnSub"].is_null() {
            let idx = v["burnSub"].as_u64().ok_or_else(|| bad("图形字幕不存在"))?;
            if !m["subs"].as_array().is_some_and(|tracks| {
                tracks
                    .iter()
                    .any(|t| t["bitmap"] == true && t["sub_index"] == idx)
            }) {
                return Err(bad("图形字幕不存在"));
            }
            cmd.args([
                "-filter_complex",
                &format!("[{video}][0:s:{idx}]overlay=eof_action=pass:repeatlast=0,{scale}[out]"),
                "-map",
                "[out]",
            ]);
        } else {
            cmd.args(["-map", &video, "-vf", &scale]);
        }

        match config.hardware.as_str() {
            "vaapi" => {
                cmd.args(["-c:v", "h264_vaapi"]);
            }
            "nvenc" => {
                cmd.args([
                    "-c:v",
                    "h264_nvenc",
                    "-pix_fmt",
                    "yuv420p",
                    "-preset",
                    "p2",
                    "-tune",
                    "ll",
                    "-forced-idr",
                    "1",
                    "-bf",
                    "0",
                ]);
            }
            "qsv" => {
                cmd.args(["-c:v", "h264_qsv"]);
            }
            _ => {
                cmd.args([
                    "-c:v",
                    "libx264",
                    "-threads",
                    "3",
                    "-preset",
                    &config.preset,
                    "-tune",
                    "zerolatency",
                    "-pix_fmt",
                    "yuv420p",
                ]);
            }
        }
        let kb = format!("{rate}k");
        cmd.args([
            "-b:v",
            &kb,
            "-maxrate",
            &kb,
            "-bufsize",
            &format!("{}k", rate * 2),
            "-force_key_frames",
            "expr:gte(t,n_forced*2)",
        ]);
    }
    cmd.args(["-map", &format!("0:a:{audio}?"), "-sn"]);
    s.child = Some(
        cmd.args([
            "-c:a",
            "aac",
            "-b:a",
            if copy { "192k" } else { "160k" },
            "-ac",
            "2",
            "-f",
            "hls",
            "-hls_time",
            "2",
            "-hls_playlist_type",
            "event",
            "-hls_flags",
            "temp_file+independent_segments",
            "-hls_segment_filename",
            "%07d.ts",
            "index.m3u8",
        ])
        .spawn()?,
    );
    if copy || config.hardware != "software" {
        let mut fallback = config.clone();
        fallback.hardware = "software".into();
        s.fallback = Some(Retry {
            path: p.into(),
            request: v.clone(),
            media: m.clone(),
            config: fallback,
        });
    }
    if !copy {
        s.info["bitrate"] = json!((rate + 160) * 1000);
    } else {
        s.info["bitrate"] = m["bitrate"].clone()
    }
    Ok(())
}
pub fn open(app: &Server, c: &Connection, u: &User, v: &V, h: &HeaderMap) -> Result<V> {
    let id = num(&v["id"]);
    let (p, m) = media(c, u, id)?;
    let sid = uid();
    let device = h
        .get("user-agent")
        .and_then(|x| x.to_str().ok())
        .unwrap_or("Unknown");
    let direct = strval(&v["quality"]) == "direct" && v["burnSub"].is_null();
    let mut s = Session {
        user: u.id,
        id,
        info: json!({
            "sid":sid,"user":u.name,"device":device,
            "id":id,"art":m["art"],"customCover":m["customCover"],"title":m["title"],
            "mode":if direct{"Direct Play"}else{"HLS"},
            "bitrate":m["bitrate"],"pos":v["offset"],"duration":m["duration"]
        }),
        last: Instant::now(),
        dir: None,
        child: None,
        fallback: None,
        active: Arc::new(AtomicBool::new(true)),
    };
    let mut sessions = app.sessions.lock().unwrap();
    sessions.retain(|k, x| x.user != u.id || k != strval(&v["previous"]));
    if sessions.len() >= 24 || sessions.values().filter(|s| s.user == u.id).count() >= 5 {
        return Err(bad("播放会话已满"));
    }
    if !direct {
        let cfg = Settings::read(c)?;
        for (key, session) in sessions.iter_mut() {
            check_encoder(key, session);
        }
        if sessions.values().filter(|s| s.child.is_some()).count() >= cfg.max_transcodes {
            return Err(bad("已达到并发转码上限"));
        }
        transcode(&p, v, &m, &mut s, &sid, &cfg)?;
    }
    let mode = s.info["mode"].clone();
    let encoder = s.info["encoder"].clone();
    sessions.insert(sid.clone(), s);
    Ok(
        json!({"mode":mode,"encoder":encoder,"sid":sid,"url":format!("/stream/{sid}/{}",if direct{"file"}else{"index.m3u8"})}),
    )
}
pub fn control(app: &Server, u: &User, op: &str, v: &V) -> Result<V> {
    let mut sessions = app.sessions.lock().unwrap();
    if op == "activity" {
        if !u.admin {
            return Err(denied());
        }
        return Ok(json!(
            sessions.values().map(|s| &s.info).collect::<Vec<_>>()
        ));
    }
    let sid = strval(&v["sid"]);
    if let Some(s) = sessions.get_mut(sid) {
        if u.id != s.user && !(u.admin && op == "stop") {
            return Err(denied());
        }
        if op == "stop" {
            sessions.remove(sid);
        } else {
            s.last = Instant::now();
            s.info["pos"] = v["pos"].clone();
            return Ok(
                json!({"ok":true,"encoder":s.info["encoder"],"fallback":s.info["fallback"],"mode":s.info["mode"]}),
            );
        }
    } else if op == "beat" {
        return Err(Error(StatusCode::GONE, "会话已结束".into()));
    }
    Ok(json!({"ok":true}))
}
async fn serve(
    p: PathBuf,
    req: Request,
    mime: Option<&str>,
    active: Option<Arc<AtomicBool>>,
) -> Result<Response> {
    let res = ServeFile::new(p).oneshot(req).await.unwrap();
    let (mut parts, body) = res.into_parts();
    parts
        .headers
        .insert("cache-control", "private, no-store".parse().unwrap());
    if let Some(mime) = mime {
        parts.headers.insert("content-type", mime.parse().unwrap());
    }
    let stream = Body::new(body).into_data_stream();
    let guarded = unfold(stream, move |mut stream| {
        let active = active.clone();
        async move {
            if active.is_some_and(|a| !a.load(Ordering::Acquire)) {
                return None;
            }
            stream.next().await.map(|v| (v, stream))
        }
    });
    Ok(Response::from_parts(parts, Body::from_stream(guarded)))
}
pub async fn stream(
    State(app): State<App>,
    Param((sid, name)): Param<(String, String)>,
    req: Request,
) -> Result<Response> {
    let (p, active, mime) = {
        let c = db()?;
        let u = auth(&app, req.headers(), &c)?;
        let sessions = app.sessions.lock().unwrap();
        let s = sessions.get(&sid).ok_or_else(denied)?;
        if s.user != u.id {
            return Err(denied());
        }
        let (p, _) = media(&c, &u, s.id)?;
        let (path, mime) = if let Some(dir) = &s.dir {
            let mime = if name == "index.m3u8" {
                "application/vnd.apple.mpegurl"
            } else if name
                .strip_suffix(".ts")
                .is_some_and(|v| v.len() == 7 && v.bytes().all(|b| b.is_ascii_digit()))
            {
                "video/mp2t"
            } else {
                return Err(denied());
            };
            (dir.join(&name), Some(mime))
        } else if name == "file" {
            (p, None)
        } else {
            return Err(denied());
        };
        (path, s.active.clone(), mime)
    };
    if mime.is_some() {
        for _ in 0..150 {
            if !active.load(Ordering::Acquire) {
                return Err(denied());
            }
            if p.is_file() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }
    serve(p, req, mime, Some(active)).await
}
pub async fn asset(
    State(app): State<App>,
    Param((id, name)): Param<(i64, String)>,
    req: Request,
) -> Result<Response> {
    let (p, m) = {
        let c = db()?;
        let u = auth(&app, req.headers(), &c)?;
        media(&c, &u, id)?
    };
    if matches!(name.as_str(), "cover" | "bg") {
        let suffix = if name == "bg" { "-bg" } else { "" };
        let code = m[if name == "bg" {
            "customBg"
        } else {
            "customCover"
        }]
        .as_str()
        .unwrap_or(strval(&m["art"]));
        let file = PathBuf::from(format!("/config/art/{code}{suffix}.jpg"));
        if !file.canonicalize()?.starts_with("/config/art") {
            return Err(denied());
        }
        return serve(file, req, Some("image/jpeg"), None).await;
    }
    let i = name.parse::<usize>().map_err(|_| denied())?;
    let t = m["subs"].get(i).ok_or_else(denied)?.clone();
    let data = tokio::task::spawn_blocking(move || {
        let mut cmd = Command::new("ffmpeg");
        cmd.args([
            "-v",
            "error",
            "-nostdin",
            "-protocol_whitelist",
            "file,pipe",
        ]);
        if t["external"] == true {
            let dir = p.parent().unwrap();
            let file = scan::safe_file(
                &dir.join(t["path"].as_str().unwrap_or_else(|| strval(&t["label"]))),
                &[dir.to_string_lossy().into_owned()],
            )?;
            cmd.args(["-format_whitelist", "srt,ass,webvtt", "-i"])
                .arg(file);
        } else {
            cmd.args(["-format_whitelist", scan::FORMATS, "-i"])
                .arg(p)
                .args(["-map", &format!("0:{}", num(&t["index"]))]);
        }
        scan::run(cmd.args(["-f", "webvtt", "pipe:1"]), 45)
    })
    .await??;
    Ok((
        [
            ("content-type", "text/vtt; charset=utf-8"),
            ("cache-control", "no-store"),
        ],
        data,
    )
        .into_response())
}
pub async fn avatar(
    State(app): State<App>,
    Param(id): Param<i64>,
    req: Request,
) -> Result<Response> {
    let file = {
        let c = db()?;
        auth(&app, req.headers(), &c)?;
        let token: String = c
            .query_row("SELECT avatar FROM users WHERE id=?", [id], |r| r.get(0))
            .optional()?
            .ok_or_else(denied)?;
        if token.len() != 32 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(denied());
        }
        PathBuf::from(format!("/config/art/avatar-{token}.jpg"))
    };
    if !file.canonicalize()?.starts_with("/config/art") {
        return Err(denied());
    }
    serve(file, req, Some("image/jpeg"), None).await
}
pub async fn local(
    State(app): State<App>,
    Param((id, idx)): Param<(i64, usize)>,
    req: Request,
) -> Result<Response> {
    let h = req.headers().clone();
    let file = tokio::task::spawn_blocking(move || -> Result<PathBuf> {
        let c = db()?;
        let user = auth(&app, &h, &c)?;
        if !user.admin {
            return Err(denied());
        }
        let (path, _) = media(&c, &user, id)?;
        scan::candidates(&c, id, &path)?
            .into_iter()
            .nth(idx)
            .map(|x| x.file)
            .ok_or_else(denied)
    })
    .await??;
    let mime = match file
        .extension()
        .unwrap()
        .to_string_lossy()
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => "image/png",
        "webp" => "image/webp",
        _ => "image/jpeg",
    };
    let mut res = serve(file, req, Some(mime), None).await?;
    res.headers_mut()
        .insert("x-content-type-options", "nosniff".parse().unwrap());
    Ok(res)
}
