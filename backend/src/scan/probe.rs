use super::*;

pub const FORMATS: &str = "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpegts,mpeg,asf,flv,mp3,flac,ogg,wav,aac,image2,image2pipe,jpeg_pipe,png_pipe,webp_pipe,bmp_pipe,gif";
pub(super) fn track_info(s: &V, sub_index: usize) -> V {
    let tags = &s["tags"];
    let lang = strval(&tags["language"]);
    let language = match lang.to_ascii_lowercase().as_str() {
        "chi" | "zho" | "zh" => "中文",
        "eng" | "en" => "英语",
        "jpn" | "ja" => "日语",
        "kor" | "ko" => "韩语",
        "fre" | "fra" | "fr" => "法语",
        "spa" | "es" => "西班牙语",
        "und" | "" => "",
        _ => lang,
    };
    let codec = strval(&s["codec_name"]);
    let name = match codec {
        "subrip" => "SRT".into(),
        "hdmv_pgs_subtitle" => "PGS".into(),
        "dvd_subtitle" => "VobSub".into(),
        "dvb_subtitle" => "DVB".into(),
        _ => codec.to_uppercase(),
    };
    let title = strval(&tags["title"]).trim();
    let label = match (language, title) {
        ("", "") => name,
        ("", t) | (t, "") => format!("{t} ({name})"),
        (l, t) => format!("{l} · {t} ({name})"),
    };
    let mut track = json!({"codec":codec,"index":s["index"],"label":label});
    if s["codec_type"] == "audio" {
        for field in ["channels", "profile", "sample_rate"] {
            track[field] = s[field].clone();
        }
    }
    if s["codec_type"] == "subtitle" {
        track["sub_index"] = json!(sub_index);
        track["bitmap"] = json!(matches!(
            codec,
            "hdmv_pgs_subtitle" | "dvd_subtitle" | "dvb_subtitle" | "xsub"
        ));
    }
    track
}
pub(super) fn record_color(m: &mut V, stream: &V) {
    for field in [
        "color_transfer",
        "color_primaries",
        "color_space",
        "pix_fmt",
    ] {
        m[field] = stream[field].clone();
    }
    m["hdr"] = json!(matches!(
        strval(&stream["color_transfer"]),
        "smpte2084" | "arib-std-b67"
    ));
}

// Older catalog entries lack color fields. Probe only the chosen video stream.
pub fn ensure_color(p: &Path, m: &mut V) -> Result<()> {
    if m["hdr"].is_boolean() {
        return Ok(());
    }
    let index = m["videoIndex"]
        .as_u64()
        .map_or_else(|| "V:0".to_owned(), |i| i.to_string());
    let raw = run(
        Command::new("ffprobe")
            .args([
                "-v",
                "error",
                "-protocol_whitelist",
                "file",
                "-format_whitelist",
                FORMATS,
                "-select_streams",
                &index,
                "-show_entries",
                "stream=color_transfer,color_primaries,color_space,pix_fmt",
                "-of",
                "json",
            ])
            .arg(p),
        5,
    )?;
    let info: V = serde_json::from_slice(&raw)?;
    record_color(m, &info["streams"][0]);
    Ok(())
}

pub(super) fn primary_video(streams: &[V], photo: bool) -> Option<&V> {
    streams.iter().find(|s| {
        s["codec_type"] == "video"
            && s["disposition"]["attached_pic"].as_i64() != Some(1)
            && (photo
                || !matches!(
                    strval(&s["codec_name"]),
                    "png" | "mjpeg" | "bmp" | "webp" | "gif"
                ))
    })
}
pub(super) fn inspect(
    p: &Path,
    kind: &str,
    key: &str,
    side: &[PathBuf],
    warnings: &mut Vec<String>,
    language: &str,
) -> Result<V> {
    let raw = run(
        Command::new("ffprobe")
            .args([
                "-v",
                "error",
                "-protocol_whitelist",
                "file",
                "-format_whitelist",
                FORMATS,
                "-show_streams",
                "-show_chapters",
                "-show_format",
                "-of",
                "json",
            ])
            .arg(p),
        25,
    )?;
    let info: V = serde_json::from_slice(&raw)?;
    let streams = info["streams"]
        .as_array()
        .ok_or_else(|| bad("无媒体轨道"))?;
    let video = primary_video(streams, kind == "photo");
    let missing = if kind == "music" {
        !streams.iter().any(|s| s["codec_type"] == "audio")
    } else {
        video.is_none()
    };
    if missing {
        return Err(bad("缺少媒体轨道"));
    }
    let stem = p.file_stem().unwrap().to_string_lossy();
    let mut m = parse(&stem);
    m["kind"] = json!(kind);
    m["ext"] = json!(extension(p));
    m["age"] = V::Null;
    if kind == "tv" {
        series(p, &mut m);
    }
    let f = &info["format"];
    let duration = strval(&f["duration"]).parse::<f64>().unwrap_or_default();
    m["duration"] = json!(duration);
    if matches!(kind, "movie" | "tv") {
        m["chapters"] = chapters::parse(&info, duration);
    }
    m["bitrate"] = json!(strval(&f["bit_rate"]).parse::<u64>().unwrap_or_default());
    if kind == "music" {
        let tags = &f["tags"];
        let (track, title) = stem.split_once(" - ").unwrap_or(("", &stem));
        m["album"] = json!(
            p.parent()
                .unwrap()
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
        );
        m["track"] = json!(track);
        m["title"] = json!(title);
        for k in ["artist", "album", "track", "title", "genre"] {
            if tags[k].is_string() {
                m[k] = tags[k].clone()
            }
        }
    }
    let mut audio = vec![];
    let mut subs = vec![];
    if let Some(stream) = video {
        for field in ["width", "height"] {
            m[field] = stream[field].clone();
        }
        m["codec"] = stream["codec_name"].clone();
        m["videoIndex"] = stream["index"].clone();
        m["videoProfile"] = stream["profile"].clone();
        record_color(&mut m, stream);
    }
    for s in streams {
        let t = track_info(s, subs.len());
        match strval(&s["codec_type"]) {
            "audio" => audio.push(t),
            "subtitle" => subs.push(t),

            _ => (),
        }
    }
    let code = uid();
    m["art"] = json!(code);
    let mut has_nfo = false;
    for path in side {
        let name = path.file_name().unwrap().to_string_lossy();
        match extension(path).as_str() {
            ext if subtitle_ext(ext) => {
                let rel = path
                    .strip_prefix(p.parent().unwrap())
                    .map_err(|_| denied())?
                    .to_string_lossy();
                subs.push(json!({"label":format!("外挂 · {name}"),"path":rel,"external":true}))
            }
            "nfo" if !has_nfo => {
                if nfo(path, &mut m).is_err() {
                    warnings.push(format!("{name} 解析失败"))
                } else {
                    has_nfo = true
                }
            }
            _ => (),
        }
    }
    ensure_art(p, &mut m, side, key, language, warnings)?;
    m["audio"] = json!(audio);
    m["subs"] = json!(subs);
    Ok(m)
}
