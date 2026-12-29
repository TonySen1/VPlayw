use super::*;

fn hls_budget() -> u64 {
    static BUDGET: std::sync::LazyLock<u64> = std::sync::LazyLock::new(|| {
        std::env::var("VPLAYW_HLS_MIB")
            .ok()
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(2048)
            .clamp(64, 65536)
            << 20
    });
    *BUDGET
}
pub(super) fn regulate(s: &mut Session) -> Result<()> {
    let Some(dir) = &s.dir else { return Ok(()) };
    let mut bytes = 0;
    for file in fs::read_dir(dir)? {
        if let Ok(meta) = file?.metadata() {
            bytes += meta.len();
        }
    }
    let child = s.child.as_mut().unwrap();
    if bytes >= hls_budget() {
        eprintln!("{} 已达到 HLS 磁盘预算", dir.display());
        s.fallback = None;
        child.kill()?;
        s.info["error"] = json!("转码缓存已达到磁盘上限，请降低画质");
        return Ok(());
    }
    // Backpressure keeps paused/slow clients within the sliding playlist on Linux.
    #[cfg(unix)]
    {
        let ahead = s.offset + s.produced.load(Ordering::Relaxed) as f64 / 1_000_000.
            - s.info["pos"].as_f64().unwrap_or(s.offset);
        let suspend = if s.suspended {
            ahead > 25.
        } else {
            ahead > 50.
        };
        if s.suspended != suspend {
            let signal = if suspend {
                libc::SIGSTOP
            } else {
                libc::SIGCONT
            };
            // SAFETY: this session owns the unreaped child, so its PID cannot be reused.
            if unsafe { libc::kill(child.id() as libc::pid_t, signal) } != 0 {
                return Err(std::io::Error::last_os_error().into());
            }
            s.suspended = suspend;
        }
    }
    Ok(())
}
pub(super) fn direct_stream(v: &V, m: &V) -> bool {
    v["software"] != true
        && v["quality"] == "original"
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
    assert!(!direct_stream(
        &json!({"quality":"original","software":true}),
        &m
    ));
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

pub(super) fn transcode(
    p: &Path,
    v: &V,
    m: &V,
    s: &mut Session,
    sid: &str,
    config: &Settings,
) -> Result<()> {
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
    let generation = uid();
    let dir = PathBuf::from("/transcode/vplayw")
        .join(sid)
        .join(&generation);
    fs::create_dir_all(&dir)?;
    if let Some(old) = s.dir.replace(dir.clone())
        && let Err(e) = fs::remove_dir_all(old)
    {
        eprintln!("清理旧分片: {e}")
    }
    s.produced = Arc::default();
    s.suspended = false;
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
        .stdout(Stdio::piped())
        .args(["-progress", "pipe:1", "-nostats", "-readrate", "2.1"])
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
            &format!("{generation}-init.mp4"),
        ]);
    }
    s.child = Some(
        cmd.args([
            "-f",
            "hls",
            "-hls_time",
            "2",
            "-hls_list_size",
            "90",
            "-hls_delete_threshold",
            "3",
            "-hls_flags",
            "temp_file+independent_segments+delete_segments",
            "-hls_segment_filename",
            &format!("{generation}-%07d.{}", if fmp4 { "m4s" } else { "ts" }),
            "index.m3u8",
        ])
        .spawn()?,
    );
    s.offset = start;
    let progress = s.produced.clone();
    let stdout = s.child.as_mut().unwrap().stdout.take().unwrap();
    std::thread::spawn(move || {
        use std::io::BufRead;
        for line in std::io::BufReader::new(stdout)
            .lines()
            .map_while(std::result::Result::ok)
        {
            if let Some(us) = line
                .strip_prefix("out_time_us=")
                .and_then(|x| x.parse().ok())
            {
                progress.store(us, Ordering::Relaxed);
            }
        }
    });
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
