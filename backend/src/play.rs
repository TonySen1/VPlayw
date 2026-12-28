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
    if let Some(mut retry) = s.fallback.take()
        && !status.success()
    {
        eprintln!(
            "FFmpeg {} exited {status}, retrying with software",
            s.info["mode"]
        );
        // A failed remux may be the first time this legacy item needs decoding.
        let _ = scan::ensure_color(&retry.path, &mut retry.media);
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
    v["quality"] == "original"
        && v["burnSub"].is_null()
        && !(m["hdr"] == true && v["hdrDisplay"] == false)
        && (m["codec"] == "h264" || (m["codec"] == "hevc" && v["hevc"] == true))
}
fn copy_audio(track: &V) -> bool {
    track["codec"] == "aac"
        && track["channels"] == 2
        && track["profile"] == "LC"
        && matches!(strval(&track["sample_rate"]), "44100" | "48000")
}
#[test]
fn stream_eligibility() {
    let m = json!({"codec":"h264"});
    let request = json!({"quality":"original"});
    assert!(direct_stream(&request, &m));
    assert!(!direct_stream(&request, &json!({"codec":"hevc"})));
    let hevc = json!({"codec":"hevc"});
    let mut capable = json!({"quality":"original","hevc":true});
    assert!(direct_stream(&capable, &hevc));
    capable["burnSub"] = json!(0);
    assert!(!direct_stream(&capable, &hevc));
    let mut track = json!({"codec":"aac","channels":2,"profile":"LC","sample_rate":"48000"});
    assert!(copy_audio(&track));
    track["channels"] = json!(6);
    assert!(!copy_audio(&track));
    assert!(!direct_stream(
        &json!({"quality":"original","burnSub":0}),
        &m
    ));
    assert!(!direct_stream(&json!({"quality":"720p"}), &m));
}
fn quality_profile(quality: &str, source_height: i64) -> Result<(i64, i64)> {
    match quality {
        "original" if source_height > 1440 => Ok((0, 16000)),
        "original" => Ok((0, 9000)),
        "1440p" => Ok((1440, 11000)),
        "1080p" => Ok((1080, 6000)),
        "720p" => Ok((720, 3000)),
        "480p" => Ok((480, 1200)),
        _ => Err(bad("画质无效")),
    }
}

fn hdr_filter(m: &V, height: i64, dimensions: &str) -> String {
    let transfer = match strval(&m["color_transfer"]) {
        "arib-std-b67" => "arib-std-b67",
        _ => "smpte2084",
    };
    // PQ/HLG files sometimes omit primaries or matrix. Default those to BT.2020.
    let primaries = match strval(&m["color_primaries"]) {
        "bt709" => "bt709",
        "smpte432" => "smpte432",
        _ => "bt2020",
    };
    let matrix = match strval(&m["color_space"]) {
        "bt709" => "bt709",
        "bt2020c" => "bt2020c",
        _ => "bt2020nc",
    };
    // Avoid a full-frame resize pass for already aligned original video.
    let aligned = [num(&m["width"]), num(&m["height"])]
        .iter()
        .all(|&n| n > 0 && n % 2 == 0);
    let resize = if height == 0 && aligned {
        String::new()
    } else {
        format!("zscale={dimensions},")
    };
    format!(
        "{resize}\
        zscale=transferin={transfer}:primariesin={primaries}:matrixin={matrix}:primaries={primaries}:transfer=linear:npl=100,\
        format=gbrpf32le,zscale=primaries=bt709,tonemap=tonemap=hable:desat=2,\
        zscale=transfer=bt709:matrix=bt709:range=limited:dither=ordered,format=yuv420p,\
        sidedata=delete:type=MASTERING_DISPLAY_METADATA,sidedata=delete:type=CONTENT_LIGHT_LEVEL"
    )
}

fn encoder_input(hardware: &str) -> &'static str {
    match hardware {
        "vaapi" => "format=nv12,hwupload",
        "qsv" => "format=nv12",
        _ => "format=yuv420p",
    }
}

#[test]
fn hdr_pipeline() {
    for transfer in ["smpte2084", "arib-std-b67"] {
        let m = json!({"codec":"hevc","hdr":true,"color_transfer":transfer});
        assert!(direct_stream(
            &json!({"quality":"original","hevc":true}),
            &m
        ));
        assert!(!direct_stream(&json!({"quality":"720p","hevc":true}), &m));
        let chain = hdr_filter(&m, 720, "w=-2:h=720");
        assert!(chain.starts_with(&format!("zscale=w=-2:h=720,zscale=transferin={transfer}")));
        assert!(chain.find("gbrpf32le").unwrap() < chain.find("tonemap=hable").unwrap());
        assert!(chain.contains("transfer=bt709:matrix=bt709"));
        assert!(chain.contains("matrixin=bt2020nc:primaries=bt2020:transfer=linear"));
        assert!(chain.contains("format=yuv420p"));
    }
    assert_eq!(encoder_input("vaapi"), "format=nv12,hwupload");
}

#[test]
fn hdr_display_and_quality() -> Result<()> {
    let mut movie = json!({"hdr":true,"codec":"hevc","width":3840,"height":2160});
    let mut request = json!({"quality":"original","hevc":true,"hdrDisplay":false});
    for codec in ["hevc", "h264"] {
        movie["codec"] = json!(codec);
        assert!(!direct_stream(&request, &movie));
        request["hdrDisplay"] = json!(true);
        assert!(direct_stream(&request, &movie));
        request["hdrDisplay"] = json!(false);
        assert!(direct_stream(&request, &json!({"codec":codec,"hdr":false})));
    }
    assert_eq!(quality_profile("original", 2160)?, (0, 16000));
    assert_eq!(quality_profile("original", 1440)?, (0, 9000));
    assert_eq!(quality_profile("original", 1080)?, (0, 9000));
    assert_eq!(quality_profile("1440p", 2160)?, (1440, 11000));
    let chain = hdr_filter(&movie, 0, "w=3840:h=2160");
    assert!(chain.starts_with("zscale=transferin="));
    assert!(chain.contains("dither=ordered"));
    assert!(hdr_filter(&movie, 1440, "w=-2:h=1440").starts_with("zscale=w=-2:h=1440,"));
    movie["width"] = json!(3839);
    assert!(hdr_filter(&movie, 0, "w=3838:h=2160").starts_with("zscale=w=3838:"));
    Ok(())
}

fn transcode(p: &Path, v: &V, m: &V, s: &mut Session, sid: &str, config: &Settings) -> Result<()> {
    s.info["fallback"] = json!(s.dir.is_some());
    let copy = s.dir.is_none() && direct_stream(v, m);
    let fmp4 = copy && m["codec"] == "hevc";
    let tone_map = !copy && m["hdr"] == true;
    let hardware = if v["software"] == true {
        "software"
    } else {
        &config.hardware
    };
    s.info["mode"] = json!(if copy { "Direct Stream" } else { "HLS" });
    if !copy {
        s.info["encoder"] = json!(match hardware {
            "nvenc" => "NVENC",
            "qsv" => "QSV",
            "vaapi" => "VAAPI",
            _ => "CPU",
        });
    }
    let (height, rate) = quality_profile(strval(&v["quality"]), num(&m["height"]))?;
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
    let gpu_frames = !copy
        && !tone_map
        && v["burnSub"].is_null()
        && matches!(strval(&m["codec"]), "hevc" | "h264");
    if !copy && hardware == "vaapi" {
        cmd.args(["-vaapi_device", "/dev/dri/renderD128"]);
    }
    if gpu_frames {
        let device = match hardware {
            "nvenc" => "cuda",
            "vaapi" => "vaapi",
            "qsv" => "qsv",
            _ => "",
        };
        if !device.is_empty() {
            cmd.args(["-hwaccel", device, "-hwaccel_output_format", device]);
        }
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
        if fmp4 {
            cmd.args(["-tag:v", "hvc1"]);
        }
    } else {
        // Some hardware scalers don't implement scale's -2 aspect-ratio shorthand.
        let dimensions = if height == 0 {
            "w=trunc(iw/2)*2:h=trunc(ih/2)*2".to_owned()
        } else if gpu_frames && matches!(hardware, "vaapi" | "qsv" | "nvenc") {
            let h = format!("trunc(min(ih\\,{height})/2)*2");
            format!("w=trunc(iw*({h})/ih/2+0.5)*2:h={h}")
        } else {
            format!("w=-2:h=trunc(min(ih\\,{height})/2)*2")
        };
        let input = encoder_input(hardware);
        let scale = match hardware {
            _ if tone_map => {
                cmd.args([
                    "-colorspace",
                    "bt709",
                    "-color_primaries",
                    "bt709",
                    "-color_trc",
                    "bt709",
                    "-color_range",
                    "tv",
                ]);
                hdr_filter(m, height, &dimensions)
            }
            "vaapi" if gpu_frames => format!("scale_vaapi={dimensions}:format=nv12"),
            "qsv" if gpu_frames => format!("scale_qsv={dimensions}:format=nv12"),
            "nvenc" if gpu_frames => format!("scale_cuda={dimensions}:format=nv12"),
            _ => format!("scale={dimensions},{input}"),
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
            let overlay = "overlay=eof_action=pass:repeatlast=0";
            let graph = if tone_map {
                // Composite SDR subtitle graphics after mapping, at the output size.
                format!(
                    "[{video}]{scale}[sdr];[0:s:{idx}][sdr]scale2ref=w=iw:h=ih[sub][base];[base][sub]{overlay},{input}[out]"
                )
            } else {
                format!("[{video}][0:s:{idx}]{overlay},{scale}[out]")
            };
            cmd.args(["-filter_complex", &graph, "-map", "[out]"]);
        } else if tone_map {
            cmd.args(["-map", &video, "-vf", &format!("{scale},{input}")]);
        } else {
            cmd.args(["-map", &video, "-vf", &scale]);
        }

        match hardware {
            "vaapi" => {
                cmd.args(["-c:v", "h264_vaapi"]);
            }
            "nvenc" => {
                cmd.args([
                    "-c:v",
                    "h264_nvenc",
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
    if copy && copy_audio(&m["audio"][audio as usize]) {
        cmd.args(["-c:a", "copy"]);
    } else {
        cmd.args([
            "-c:a",
            "aac",
            "-b:a",
            if copy { "192k" } else { "160k" },
            "-ac",
            "2",
        ]);
    }
    if fmp4 {
        cmd.args([
            "-hls_segment_type",
            "fmp4",
            "-hls_fmp4_init_filename",
            "init.mp4",
        ]);
    }
    s.child = Some(
        cmd.args([
            "-f",
            "hls",
            "-hls_time",
            "2",
            "-hls_playlist_type",
            "event",
            "-hls_flags",
            "temp_file+independent_segments",
            "-hls_segment_filename",
            if fmp4 { "%07d.m4s" } else { "%07d.ts" },
            "index.m3u8",
        ])
        .spawn()?,
    );
    if copy || hardware != "software" {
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
    let (p, mut m) = media(c, u, id)?;
    let sid = uid();
    let device = h
        .get("user-agent")
        .and_then(|x| x.to_str().ok())
        .unwrap_or("Unknown");
    let direct = strval(&v["quality"]) == "direct" && v["burnSub"].is_null();
    if !direct && (v["hdrDisplay"] == false || !direct_stream(v, &m)) {
        // Keep slow storage probes outside the sessions lock.
        let _ = scan::ensure_color(&p, &mut m);
    }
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
fn segment_mime(name: &str) -> Option<&'static str> {
    match name {
        "index.m3u8" => Some("application/vnd.apple.mpegurl"),
        "init.mp4" => Some("video/mp4"),
        _ => {
            let (index, ext) = name.split_once('.')?;
            if index.len() != 7 || !index.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            match ext {
                "ts" => Some("video/mp2t"),
                "m4s" => Some("video/iso.segment"),
                _ => None,
            }
        }
    }
}
#[test]
fn segment_paths() {
    for name in ["init.mp4", "0000001.m4s", "1234567.ts", "index.m3u8"] {
        assert!(segment_mime(name).is_some());
    }
    for name in [
        "../init.mp4",
        "1.m4s",
        "00000000.m4s",
        "000000a.m4s",
        "1234567.mp4",
        "1234567.m4s.tmp",
    ] {
        assert!(segment_mime(name).is_none());
    }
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
            let mime = segment_mime(&name).ok_or_else(denied)?;
            (dir.join(&name), Some(mime))
        } else if name == "file" {
            (p, None)
        } else {
            return Err(denied());
        };
        (path, s.active.clone(), mime)
    };
    if mime.is_some() {
        for attempt in 0..188 {
            if !active.load(Ordering::Acquire) {
                return Err(denied());
            }
            if p.is_file() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(if attempt < 50 { 25 } else { 100 })).await;
        }
    }
    serve(p, req, mime, Some(active)).await
}
fn sami_vtt(bytes: &[u8]) -> Result<Vec<u8>> {
    use encoding_rs::{Encoding, GB18030, UTF_16BE, UTF_16LE};
    use regex::Regex;
    use std::fmt::Write;
    let prefix = bytes[..bytes.len().min(128)].as_chunks::<2>().0;
    let raw = if let Some((encoding, skip)) = Encoding::for_bom(bytes) {
        encoding.decode_without_bom_handling(&bytes[skip..]).0
    } else if prefix.contains(b"<\0") {
        UTF_16LE.decode_without_bom_handling(bytes).0
    } else if prefix.contains(b"\0<") {
        UTF_16BE.decode_without_bom_handling(bytes).0
    } else {
        std::str::from_utf8(bytes)
            .map(std::borrow::Cow::Borrowed)
            .unwrap_or_else(|_| GB18030.decode(bytes).0)
    };
    fn time(ms: u64) -> String {
        format!(
            "{:02}:{:02}:{:02}.{:03}",
            ms / 3600000,
            ms / 60000 % 60,
            ms / 1000 % 60,
            ms % 1000
        )
    }
    let sync = Regex::new(r#"(?i)<sync\b[^<>]*?\bstart\s*=\s*["']?([0-9]{1,12})[^<>]*>"#).unwrap();
    let breaks = Regex::new(r"(?i)<(?:br|p)\b[^<>]*>").unwrap();
    let tags = Regex::new(r"<[^<>]*>").unwrap();
    let spaces = Regex::new(r"(?i)&(?:nbsp|#160|#xa0);?").unwrap();
    let mut points = sync
        .captures_iter(&raw)
        .map(|c| (c[1].parse::<u64>().unwrap(), c.get(0).unwrap()))
        .peekable();
    let mut out = String::from("WEBVTT\n\n");
    while let Some((start, tag)) = points.next() {
        let (end, until) = points
            .peek()
            .map_or((start + 3000, raw.len()), |(ms, next)| (*ms, next.start()));
        let body = breaks.replace_all(&raw[tag.end()..until], "\n");
        let body = tags.replace_all(&body, "");
        let body = spaces.replace_all(&body, " ");
        let cue = body
            .lines()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("\n");
        if !cue.is_empty() && end > start {
            writeln!(
                out,
                "{} --> {}\n{}\n",
                time(start),
                time(end),
                cue.replace("-->", "--&gt;")
            )
            .unwrap();
        }
    }
    if out == "WEBVTT\n\n" {
        return Err(bad("未找到有效字幕时间轴"));
    }
    Ok(out.into_bytes())
}
#[test]
fn sami_encodings() {
    let raw = "<SAMI><SYNC Start='500'><P><font>中文<BR>字幕<sync start=2100><p>&nbsp;</SAMI>";
    let expected = "WEBVTT\n\n00:00:00.500 --> 00:00:02.100\n中文\n字幕\n\n";
    let utf16: Vec<_> = "\u{feff}"
        .encode_utf16()
        .chain(raw.encode_utf16())
        .flat_map(u16::to_le_bytes)
        .collect();
    for bytes in [raw.as_bytes(), &encoding_rs::GBK.encode(raw).0, &utf16] {
        assert_eq!(sami_vtt(bytes).unwrap(), expected.as_bytes());
    }
    assert!(sami_vtt(b"<sync start=0>&nbsp;").is_err());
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
            if file
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("smi") || e.eq_ignore_ascii_case("sami"))
            {
                if file.metadata()?.len() > 10 * 1024 * 1024 {
                    return Err(bad("SMI 字幕超过 10 MB"));
                }
                return sami_vtt(&fs::read(file)?);
            }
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
