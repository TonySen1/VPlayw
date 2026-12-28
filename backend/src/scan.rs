use super::*;
use notify::{Event, RecursiveMode, Watcher};
use regex::Regex;
use std::{io::Read, process::Stdio, sync::LazyLock, thread};
use wait_timeout::ChildExt;
use walkdir::WalkDir;

#[derive(Default, serde::Serialize)]
pub struct Status {
    running: bool,
    finished: i64,
    warnings: Vec<String>,
    count: usize,
}
pub fn root(p: &Path) -> Result<PathBuf> {
    let p = p
        .canonicalize()
        .map_err(|_| bad("无法读取目录，请检查 /media 挂载"))?;
    if !p.is_dir() || !p.starts_with("/media") {
        return Err(denied());
    }
    Ok(p)
}
pub fn safe_file(p: &Path, roots: &[String]) -> Result<PathBuf> {
    let file = p.canonicalize()?;
    if file.is_file()
        && roots
            .iter()
            .any(|r| file.starts_with(r) && file.starts_with("/media"))
    {
        Ok(file)
    } else {
        Err(denied())
    }
}
pub fn run(cmd: &mut Command, secs: u64) -> Result<Vec<u8>> {
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut pipe = child.stdout.take().unwrap().take(16 << 20);
    let reader = thread::spawn(move || {
        let mut data = Vec::new();
        pipe.read_to_end(&mut data).map(|_| data)
    });
    let ok = match child.wait_timeout(Duration::from_secs(secs))? {
        Some(s) => s.success(),
        None => {
            let _ = child.kill();
            child.wait()?;
            false
        }
    };
    let data = reader.join().map_err(|_| bad("读取失败"))??;
    if !ok || data.len() >= 16 << 20 {
        return Err(bad("媒体处理失败或超时"));
    }
    Ok(data)
}
fn extension(p: &Path) -> String {
    p.extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase()
}
fn matches_kind(p: &Path, kind: &str) -> bool {
    let e = extension(p);
    match kind {
        "music" => matches!(
            e.as_str(),
            "mp3" | "flac" | "m4a" | "ogg" | "wav" | "aac" | "opus"
        ),
        "photo" => matches!(
            e.as_str(),
            "jpg" | "jpeg" | "webp" | "png" | "bmp" | "gif" | "avif"
        ),
        _ => matches!(
            e.as_str(),
            "mp4" | "webm" | "mkv" | "mov" | "avi" | "m4v" | "ts" | "wmv" | "flv"
        ),
    }
}
static EP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)s(\d{1,3})e(\d{1,4})").unwrap());
static YEAR: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\b(19\d\d|20\d\d)\b").unwrap());
fn parse(stem: &str) -> V {
    let clean = stem.replace(['.', '_'], " ");
    let ep = EP.captures(&clean);
    let year = YEAR.find(&clean);
    let cut = ep
        .as_ref()
        .and_then(|c| c.get(0))
        .or(year)
        .map_or(clean.len(), |x| x.start());
    let title = clean[..cut].trim_matches([' ', '-', '(', '[', '（']);
    let part = |i: usize| {
        ep.as_ref()
            .and_then(|c| c.get(i))
            .and_then(|x| x.as_str().parse::<u32>().ok())
            .unwrap_or(0)
    };
    json!({"title":if title.is_empty(){stem}else{title},"year":year.map_or("",|x|x.as_str()),"season":part(1),"episode":part(2)})
}
#[derive(Debug)]
pub struct Candidate {
    pub file: PathBuf,
    pub kind: &'static str,
    rank: usize,
}
fn bg_rank(base: &str, stem: &str) -> Option<usize> {
    [
        "backdrop",
        "fanart",
        &format!("{stem}-backdrop"),
        &format!("{stem}-fanart"),
        "landscape",
    ]
    .iter()
    .position(|x| *x == base)
}
fn classify(
    base: &str,
    stem: &str,
    season: i64,
    level: usize,
    metadata: bool,
) -> Option<(&'static str, usize)> {
    if [
        "logo",
        "clearlogo",
        "clearart",
        "disc",
        "banner",
        "character",
    ]
    .iter()
    .any(|x| {
        base == *x
            || base.ends_with(&format!("-{x}"))
            || base.starts_with(&format!("{x}-"))
            || base.starts_with(&format!("{x}."))
    }) {
        return None;
    }
    if metadata {
        return Some(if base == stem {
            ("other", 80 + level)
        } else {
            ("other", 100)
        });
    }
    if let Some(i) = bg_rank(base, stem) {
        return Some(("bg", level * 10 + i));
    }
    if let Some(i) = [
        "poster",
        "folder",
        "cover",
        &format!("season{season:02}-poster"),
        &format!("{stem}-poster"),
        stem,
    ]
    .iter()
    .position(|x| *x == base)
    {
        return Some(("poster", i * 2 + level));
    }
    if base == format!("{stem}-thumb") {
        return Some(("other", 70 + level));
    }
    if base.ends_with("-thumb") {
        return Some(("other", 90 + level));
    }
    Some(("other", 100))
}
#[derive(Default)]
struct Sidecars {
    dir: PathBuf,
    files: Vec<(PathBuf, usize, bool)>,
}
impl Sidecars {
    fn index(&mut self, p: &Path, roots: &[String]) {
        let dir = p.parent().unwrap();
        if self.dir == dir {
            return;
        }
        self.dir = dir.into();
        self.files.clear();
        let boundary = roots
            .iter()
            .map(Path::new)
            .filter(|r| dir.starts_with(r))
            .max_by_key(|r| r.components().count());
        let Some(root) = boundary else { return };
        for (depth, folder) in dir.ancestors().take(2).enumerate() {
            if !folder.starts_with(root) {
                break;
            }
            for e in fs::read_dir(folder).into_iter().flatten().flatten() {
                let path = e.path();
                let Ok(t) = e.file_type() else { continue };
                if t.is_dir() && e.file_name().eq_ignore_ascii_case("metadata") {
                    for child in fs::read_dir(&path).into_iter().flatten().flatten() {
                        if child.file_type().is_ok_and(|x| x.is_file()) {
                            self.files.push((child.path(), depth, true))
                        }
                    }
                } else if depth == 0 && t.is_dir() && subtitle_dir(&path) {
                    for child in fs::read_dir(path).into_iter().flatten().flatten() {
                        if child.file_type().is_ok_and(|x| x.is_file())
                            && subtitle_ext(&extension(&child.path()))
                        {
                            self.files.push((child.path(), depth, false))
                        }
                    }
                } else if t.is_file() {
                    self.files.push((path, depth, false))
                }
            }
        }
        self.files.sort_by(|a, b| a.0.cmp(&b.0));
    }
    fn find(
        &mut self,
        p: &Path,
        roots: &[String],
        tv: bool,
        include_other: bool,
    ) -> (Vec<PathBuf>, Vec<Candidate>) {
        self.index(p, roots);
        let raw = p.file_stem().unwrap().to_string_lossy();
        let stem = raw.to_lowercase();
        let mut info = parse(&raw);
        if tv {
            series(p, &mut info)
        }
        let season = num(&info["season"]).max(1);
        let mut aux = vec![];
        let mut images = vec![];
        for (path, depth, meta) in &self.files {
            if path == p {
                continue;
            }
            let ext = extension(path);
            let base = path
                .file_stem()
                .unwrap_or_default()
                .to_string_lossy()
                .to_lowercase();
            if !meta
                && *depth == 0
                && subtitle_ext(&ext)
                && (base == stem || base.starts_with(&format!("{stem}.")))
            {
                aux.push((0, path.clone()))
            }
            if !meta && ext == "nfo" {
                if *depth == 0 && base == stem {
                    aux.push((0, path.clone()))
                } else if base == "tvshow" && tv || base == "movie" && *depth == 0 {
                    aux.push((1 + depth, path.clone()))
                }
            }
            if matches!(ext.as_str(), "jpg" | "jpeg" | "png" | "webp")
                && let Some((kind, rank)) = classify(&base, &stem, season, *depth, *meta)
                && (include_other || rank < 100)
                && safe_file(path, roots).is_ok()
            {
                images.push(Candidate {
                    file: path.clone(),
                    kind,
                    rank,
                })
            }
        }
        images.sort_by_key(|x| (x.rank, x.kind));
        aux.sort_by_key(|x| x.0);
        (aux.into_iter().map(|x| x.1).collect(), images)
    }
}
pub fn candidates(c: &Connection, id: i64, p: &Path) -> Result<Vec<Candidate>> {
    let (roots, kind): (String, String) = c.query_row(
        "SELECT roots,kind FROM libs JOIN media ON lib=libs.id WHERE media.id=? AND path=?",
        params![id, p.to_string_lossy()],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let roots: Vec<String> = serde_json::from_str(&roots)?;
    Ok(Sidecars::default().find(p, &roots, kind == "tv", true).1)
}
fn nfo(path: &Path, m: &mut V) -> Result<()> {
    let mut data = String::new();
    fs::File::open(path)?
        .take(2 << 20)
        .read_to_string(&mut data)?;
    let doc = roxmltree::Document::parse(&data).map_err(|_| bad("NFO 格式错误"))?;
    let tags = |tag: &str| {
        doc.root_element()
            .children()
            .filter(|x| x.has_tag_name(tag))
            .filter_map(|x| x.text())
            .collect::<Vec<_>>()
            .join(" / ")
    };
    for (key, tag) in [
        ("title", "title"),
        ("overview", "plot"),
        ("year", "year"),
        ("genre", "genre"),
        ("album", "album"),
        ("artist", "artist"),
        ("director", "director"),
    ] {
        let s = tags(tag);
        if !s.is_empty() {
            m[key] = json!(s)
        }
    }
    let rating = tags("mpaa");
    m["age"] = json!(match rating.as_str() {
        "G" | "TV-G" => 0,
        "PG" | "TV-PG" => 8,
        "PG-13" => 13,
        "TV-14" => 14,
        "R" => 17,
        _ => tags("agerating")
            .parse::<i32>()
            .map(|n| n.clamp(0, 18))
            .unwrap_or(-1),
    });
    if m["age"] == -1 {
        m["age"] = V::Null;
    }
    m["cast"] = json!(
        doc.descendants()
            .filter(|x| x.has_tag_name("actor"))
            .filter_map(|x| x.children().find(|n| n.has_tag_name("name"))?.text())
            .collect::<Vec<_>>()
    );
    Ok(())
}
fn image(input: &Path, output: &Path, width: &str, seek: bool) -> bool {
    let mut cmd = Command::new("ffmpeg");
    cmd.args([
        "-nostdin",
        "-v",
        "error",
        "-y",
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        FORMATS,
    ]);
    if seek {
        cmd.args(["-ss", "1"]);
    }
    run(
        cmd.arg("-i")
            .arg(input)
            .args([
                "-frames:v",
                "1",
                "-vf",
                &if width == "frame" {
                    "scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720".into()
                } else {
                    format!("scale={width}:-2")
                },
                "-q:v",
                "3",
            ])
            .arg(output),
        25,
    )
    .is_ok()
        && output.is_file()
}
pub const FORMATS: &str = "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpegts,mpeg,asf,flv,mp3,flac,ogg,wav,aac,image2,image2pipe,jpeg_pipe,png_pipe,webp_pipe,bmp_pipe,gif";
fn fetch(url: &str) -> Option<Vec<u8>> {
    run(
        Command::new("curl").args(["-fsS", "--max-time", "12", url]),
        14,
    )
    .ok()
}
fn tmdb(key: &str, m: &mut V, art: &Path, bg: &Path, language: &str) -> Option<()> {
    let kind = if m["kind"] == "tv" { "tv" } else { "movie" };
    let param = if kind == "tv" {
        "first_air_date_year"
    } else {
        "year"
    };
    let query = strval(if kind == "tv" {
        &m["show"]
    } else {
        &m["title"]
    })
    .bytes()
    .map(|b| format!("%{b:02X}"))
    .collect::<String>();
    let call = |path: String| {
        serde_json::from_slice::<V>(&fetch(&format!(
            "https://api.themoviedb.org/3/{path}&api_key={key}&language={language}"
        ))?)
        .ok()
    };
    let search = call(format!(
        "search/{kind}?query={query}&{param}={}",
        strval(&m["year"])
    ))?;
    let id = search["results"][0]["id"].as_u64()?;
    let detail = call(format!("{kind}/{id}?append_to_response=credits"))?;
    for (field, path, size) in [("poster_path", art, "w500"), ("backdrop_path", bg, "w1280")] {
        if !path.exists()
            && let Some(p) = detail[field].as_str()
            && let Some(bytes) = fetch(&format!("https://image.tmdb.org/t/p/{size}{p}"))
        {
            fs::write(path, bytes).ok()?;
        }
    }
    if strval(&m["overview"]).is_empty() {
        m["overview"] = detail["overview"].clone()
    }
    if strval(&m["genre"]).is_empty() {
        m["genre"] = json!(
            detail["genres"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|g| strval(&g["name"]))
                .collect::<Vec<_>>()
                .join(" / ")
        )
    }
    if m["cast"].as_array().is_none_or(Vec::is_empty) {
        m["cast"] = json!(
            detail["credits"]["cast"]
                .as_array()
                .into_iter()
                .flatten()
                .take(15)
                .map(|x| &x["name"])
                .collect::<Vec<_>>()
        )
    }
    if let Some(crew) = detail["credits"]["crew"].as_array() {
        m["director"] = json!(
            crew.iter()
                .filter(|x| matches!(strval(&x["job"]), "Director" | "Producer"))
                .take(4)
                .map(|x| strval(&x["name"]))
                .collect::<Vec<_>>()
                .join(" / ")
        )
    }
    Some(())
}
fn subtitle_ext(ext: &str) -> bool {
    matches!(ext, "srt" | "ass" | "ssa" | "vtt" | "smi" | "sami")
}
fn subtitle_dir(path: &Path) -> bool {
    path.file_name().is_some_and(|name| {
        ["subs", "subtitles"]
            .iter()
            .any(|n| name.eq_ignore_ascii_case(n))
    })
}
fn movie_subtitles(dir: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let Ok(t) = entry.file_type() else { continue };
        if t.is_file() {
            files.push(entry.path())
        } else if t.is_dir() && subtitle_dir(&entry.path()) {
            files.extend(
                fs::read_dir(entry.path())
                    .into_iter()
                    .flatten()
                    .flatten()
                    .filter(|x| x.file_type().is_ok_and(|t| t.is_file()))
                    .map(|x| x.path()),
            )
        }
    }
    files.retain(|x| subtitle_ext(&extension(x)));
    files.sort();
    files
}

fn track_info(s: &V, sub_index: usize) -> V {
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
fn record_color(m: &mut V, stream: &V) {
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

fn primary_video(streams: &[V], photo: bool) -> Option<&V> {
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
fn inspect(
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
    let art = PathBuf::from(format!("/config/art/{code}.jpg"));
    let bg = PathBuf::from(format!("/config/art/{code}-bg.jpg"));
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
            "jpg" | "jpeg" | "png" | "webp" if kind != "photo" => {
                let base = path.file_stem().unwrap().to_string_lossy().to_lowercase();
                let dest = if bg_rank(&base, &stem.to_lowercase()).is_some() {
                    &bg
                } else {
                    &art
                };
                if !dest.exists()
                    && !image(path, dest, if dest == &bg { "1280" } else { "800" }, false)
                {
                    let _ = fs::remove_file(dest);
                }
            }
            _ => (),
        }
    }
    if !key.is_empty()
        && matches!(kind, "movie" | "tv")
        && tmdb(key, &mut m, &art, &bg, language).is_none()
    {
        warnings.push(format!("{stem} TMDB 未命中"))
    }
    if !art.exists() && !image(p, &art, "540", duration > 2.) && !image(p, &art, "540", false) {
        run(
            Command::new("ffmpeg")
                .args([
                    "-v",
                    "error",
                    "-y",
                    "-protocol_whitelist",
                    "file",
                    "-format_whitelist",
                    FORMATS,
                    "-t",
                    "30",
                    "-i",
                ])
                .arg(p)
                .args([
                    "-filter_complex",
                    "showwavespic=s=540x540:colors=orange",
                    "-frames:v",
                    "1",
                ])
                .arg(&art),
            20,
        )?;
    }
    let frame_size = if matches!(kind, "movie" | "tv") {
        "frame"
    } else {
        "1280"
    };
    if !bg.exists() && (kind == "music" || !image(p, &bg, frame_size, duration > 2.)) {
        fs::copy(&art, &bg)?;
    }
    m["audio"] = json!(audio);
    m["subs"] = json!(subs);
    Ok(m)
}
pub fn refresh(c: &Connection, id: i64, path: &Path) -> Result<()> {
    let lib: i64 = c.query_row("SELECT lib FROM media WHERE id=?", [id], |r| r.get(0))?;
    let library = api::libraries(c)?
        .into_iter()
        .find(|l| num(&l["id"]) == lib)
        .ok_or_else(denied)?;
    c.execute("UPDATE media SET stamp='' WHERE id=?", [id])?;
    let mut warnings = vec![];
    sync_one(
        c,
        &mut Sidecars::default(),
        &library,
        path,
        &setting(c, "tmdb")?,
        &mut warnings,
    )?;
    for warning in warnings {
        eprintln!("{warning}")
    }
    Ok(())
}
fn sync_one(
    c: &Connection,
    sidecars: &mut Sidecars,
    l: &V,
    path: &Path,
    key: &str,
    warnings: &mut Vec<String>,
) -> Result<()> {
    let roots: Vec<String> = serde_json::from_value(l["roots"].clone())?;
    let p = safe_file(path, &roots)?;
    let (mut side, images) = sidecars.find(&p, &roots, l["kind"] == "tv", false);
    if l["kind"] == "movie"
        && sidecars
            .files
            .iter()
            .filter(|(file, depth, meta)| !*meta && *depth == 0 && matches_kind(file, "movie"))
            .take(2)
            .count()
            == 1
    {
        for file in movie_subtitles(p.parent().unwrap()) {
            if safe_file(&file, &roots).is_ok() && !side.contains(&file) {
                side.push(file)
            }
        }
    }
    if l["kind"] != "photo" {
        side.extend(images.into_iter().map(|x| x.file));
    }
    for child in &side {
        safe_file(child, &roots)?;
    }
    let filename = p.to_string_lossy();
    let id = num(&l["id"]);
    let mut stamp = format!("v8:{}", setting(c, "revision")?);
    for file in std::iter::once(&p).chain(&side) {
        let meta = file.metadata()?;
        stamp.push_str(&format!("{file:?}{}{:?}", meta.len(), meta.modified()?));
    }
    let old: Option<String> = c
        .query_row(
            "SELECT stamp FROM media WHERE lib=? AND path=?",
            params![id, filename],
            |r| r.get(0),
        )
        .optional()?;
    if old.as_ref() == Some(&stamp) {
        return Ok(());
    }
    let data = inspect(
        &p,
        strval(&l["kind"]),
        key,
        &side,
        warnings,
        &Settings::read(c)?.language,
    )?;
    c.execute("INSERT INTO media(lib,path,stamp,data) SELECT id,?,?,? FROM libs WHERE id=? AND roots=? ON CONFLICT(lib,path) DO UPDATE SET stamp=excluded.stamp,data=excluded.data,edits=CASE WHEN json_type(edits,'$.locked') IS NULL THEN edits ELSE (SELECT json_group_object(key,json(CASE WHEN type='array' THEN value ELSE json_quote(value) END)) FROM json_each(edits) WHERE key IN ('locked','customCover','customBg') OR (key='show' AND 'title' IN (SELECT value FROM json_each(edits,'$.locked'))) OR key IN (SELECT value FROM json_each(edits,'$.locked'))) END",params![filename,stamp,data.to_string(),id,l["roots"].to_string()])?;
    Ok(())
}
fn scan_library(
    c: &Connection,
    key: &str,
    s: &mut Status,
    lib: &V,
    mut checkpoint: impl FnMut(&mut Status) -> Result<()>,
) -> Result<()> {
    let mut sidecars = Sidecars::default();
    let roots: Vec<String> = serde_json::from_value(lib["roots"].clone())?;
    let mut complete = true;
    for folder in roots {
        let Ok(dir) = root(Path::new(&folder)) else {
            s.warnings.push(format!("{folder} 不可用"));
            complete = false;
            continue;
        };
        for entry in WalkDir::new(dir).follow_root_links(false) {
            checkpoint(s)?;
            let e = match entry {
                Ok(e) => e,
                Err(e) => {
                    s.warnings.push(e.to_string());
                    complete = false;
                    continue;
                }
            };
            if !e.file_type().is_file() || !matches_kind(e.path(), strval(&lib["kind"])) {
                continue;
            }
            if let Err(err) = sync_one(c, &mut sidecars, lib, e.path(), key, &mut s.warnings) {
                s.warnings.push(format!("{} {}", e.path().display(), err.1))
            } else {
                s.count += 1
            }
            s.warnings.truncate(100);
        }
    }
    if complete {
        let mut q = c.prepare("SELECT id,path FROM media WHERE lib=?")?;
        let files = q
            .query_map([num(&lib["id"])], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (id, p) in files {
            checkpoint(s)?;
            if matches!(Path::new(&p).try_exists(), Ok(false)) {
                c.execute("DELETE FROM media WHERE id=?", [id])?;
            }
        }
    }
    Ok(())
}

fn scan(
    s: &mut Status,
    only: i64,
    rx: &std::sync::mpsc::Receiver<i64>,
    rescan: &mut bool,
) -> Result<()> {
    let _guard = backup::ACCESS.read().unwrap();
    let c = db()?;
    let key = setting(&c, "tmdb")?;
    let mut libs = api::libraries(&c)?;
    libs.retain(|lib| only == 0 || num(&lib["id"]) == only);
    // Give empty libraries a first page before rechecking large NAS trees.
    let populated = c
        .prepare("SELECT DISTINCT lib FROM media")?
        .query_map([], |row| row.get::<_, i64>(0))?
        .collect::<rusqlite::Result<std::collections::HashSet<_>>>()?;
    libs.sort_by_key(|lib| populated.contains(&num(&lib["id"])));
    for lib in libs {
        scan_library(&c, &key, s, &lib, |s| {
            // Pause the walk between files. Never run two scanners on the same DB.
            if let Ok(id) = rx.try_recv() {
                if id == 0 {
                    *rescan = true;
                } else if let Some(next) = api::libraries(&c)?.iter().find(|l| num(&l["id"]) == id)
                {
                    scan_library(&c, &key, s, next, |_| Ok(()))?;
                }
            }
            Ok(())
        })?;
    }
    trickplay::clean(&c)?;
    chapters::clean(&c)?;
    let active = active_art(&c)?;
    for e in fs::read_dir("/config/art")?.flatten() {
        let name = e.file_name();
        let n = name.to_string_lossy();
        let n = n.strip_prefix("avatar-").unwrap_or(&n);
        if let Some(code) = n.get(..32)
            && code.bytes().all(|b| b.is_ascii_hexdigit())
            && !active.contains(code)
            && e.metadata()
                .and_then(|x| x.modified())
                .is_ok_and(|x| x.elapsed().is_ok_and(|d| d.as_secs() > 3600))
            && matches!(&n[32..], ".jpg" | "-bg.jpg")
        {
            let _ = fs::remove_file(e.path());
        }
    }
    Ok(())
}
pub fn start(app: App, rx: std::sync::mpsc::Receiver<i64>) {
    thread::spawn(move || {
        let notify = app.trigger.clone();
        // Registering recursive watches walks the NAS tree. Keep the watcher
        // alive in the handle without blocking the initial library scan.
        let _watcher = thread::spawn(move || {
            let mut watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
                if event.is_ok_and(|e| !e.kind.is_access())
                    && db().and_then(|c| Settings::read(&c)).is_ok_and(|s| s.watch)
                {
                    let _ = notify.try_send(0);
                }
            })
            .ok();
            if let Some(w) = &mut watcher
                && let Err(e) = w.watch(Path::new("/media"), RecursiveMode::Recursive)
            {
                eprintln!("{e}")
            }
            watcher
        });
        let mut only = 0;
        loop {
            app.scan.lock().unwrap().running = true;
            let mut s = Status::default();
            let mut rescan = false;
            if let Err(e) = scan(&mut s, only, &rx, &mut rescan) {
                s.warnings.push(e.1)
            }
            s.finished = now();
            *app.scan.lock().unwrap() = s;
            let minutes = db()
                .and_then(|c| setting(&c, "interval"))
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(30);
            only = if rescan {
                0
            } else {
                rx.recv_timeout(Duration::from_secs(minutes * 60))
                    .unwrap_or(0)
            };
            thread::sleep(Duration::from_millis(400));
        }
    });
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn color_metadata() {
        for (transfer, hdr) in [
            ("smpte2084", true),
            ("arib-std-b67", true),
            ("bt709", false),
            ("unknown", false),
        ] {
            let mut m = json!({});
            record_color(
                &mut m,
                &json!({"color_transfer":transfer, "pix_fmt":"yuv420p10le", "color_primaries":"bt2020"}),
            );
            assert_eq!(m["hdr"], hdr);
            assert_eq!(m["color_transfer"], transfer);
            assert_eq!(m["pix_fmt"], "yuv420p10le");
            assert_eq!(m["color_primaries"], "bt2020");
        }
    }
    #[test]
    fn subtitle_tracks() {
        let t = track_info(
            &json!({"tags":{"language":"chi","title":"简体"},"codec_name":"subrip","codec_type":"subtitle"}),
            0,
        );
        assert_eq!(t["label"], "中文 · 简体 (SRT)");
        for codec in ["hdmv_pgs_subtitle", "dvd_subtitle", "dvb_subtitle", "xsub"] {
            let t = track_info(&json!({"codec_name":codec,"codec_type":"subtitle"}), 2);
            assert_eq!(t["bitmap"], true);
            assert_eq!(t["sub_index"], 2);
        }
    }
    #[test]
    fn foreign_subtitles() {
        let dir = std::env::current_dir().unwrap().join(uid());
        fs::create_dir_all(dir.join("SuBs")).unwrap();
        fs::create_dir(dir.join("Subtitles")).unwrap();
        for f in [
            "film.mp4",
            "different.srt",
            "film.SMI",
            "SuBs/film.zh.sami",
            "Subtitles/other.smi",
            "SuBs/a.ssa",
            "Subtitles/b.VTT",
            "ignored.txt",
        ] {
            fs::write(dir.join(f), "").unwrap();
        }
        let files = movie_subtitles(&dir);
        let (episode, _) = Sidecars::default().find(
            &dir.join("film.mp4"),
            &[dir.to_string_lossy().into_owned()],
            true,
            false,
        );
        assert_eq!(episode.len(), 2);
        assert!(episode.contains(&dir.join("SuBs/film.zh.sami")));
        assert!(episode.contains(&dir.join("film.SMI")));
        fs::remove_dir_all(&dir).unwrap();
        assert_eq!(files.len(), 6);
        assert!(files.contains(&dir.join("different.srt")));
        assert!(files.contains(&dir.join("SuBs/a.ssa")));
    }
    #[test]
    fn ignores_embedded_cover() {
        let streams = [
            json!({"codec_type":"video","codec_name":"h264","width":1920,"height":1080}),
            json!({"codec_type":"video","codec_name":"png","width":250,"height":100,"disposition":{"attached_pic":1}}),
            json!({"codec_type":"video","codec_name":"hevc"}),
        ];
        assert_eq!(primary_video(&streams, false), Some(&streams[0]));
        assert_eq!(primary_video(&streams[1..], false), Some(&streams[2]));
        let png = json!({"codec_type":"video","codec_name":"png"});
        assert!(primary_video(std::slice::from_ref(&png), false).is_none());
        assert!(primary_video(&[png], true).is_some());
    }
    #[test]
    fn titles() {
        let m = parse("流浪地球.2019.1080p");
        assert_eq!(m["year"], "2019");
        assert_eq!(m["title"], "流浪地球");
        assert_eq!(parse("Dune (2021)")["title"], "Dune");
    }
    #[test]
    fn episode() {
        let m = parse("Planet.Earth.S02E03");
        assert_eq!(m["season"], 2);
        assert_eq!(m["episode"], 3);
        assert_eq!(m["title"], "Planet Earth");
    }
    #[test]
    fn boundaries() {
        assert!(root(Path::new(".")).is_err());
        assert!(safe_file(Path::new("Cargo.toml"), &[".".into()]).is_err());
    }
}
static SEASON: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?:^|[\s._-])(?:season\s*|s)(\d{1,3})(?:$|\s)|第\s*(\d+)\s*季").unwrap()
});
static NOISE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)[(（]\s*(?:19|20)\d{2}\s*[)）]|电视剧|(?:4k|8k|720p|1080p|2160p|web[- .]?dl|bluray|h[.]?26[45]|hevc|hdr|mkv|mp4)\b").unwrap()
});
static NUMBER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?:^|[ ._-])(?:ep?|第)\s*(\d{1,4})|第(\d{1,4})集|^(\d{1,4})(?:$|[ ._-])")
        .unwrap()
});
fn series(p: &Path, m: &mut V) {
    let dir = p.parent().unwrap();
    let stem = p.file_stem().unwrap().to_string_lossy();
    let mut season = num(&m["season"]);
    let mut show = String::new();
    for folder in dir.ancestors().take(2) {
        let Some(name) = folder.file_name() else {
            break;
        };
        let name = name.to_string_lossy();
        if matches!(
            name.to_lowercase().as_str(),
            "tv" | "media" | "shows" | "剧集" | "电视剧"
        ) {
            break;
        }
        if let Some(year) = YEAR.find(&name) {
            m["year"] = json!(year.as_str())
        }
        if season == 0
            && let Some(c) = SEASON.captures(&name)
        {
            season = c
                .iter()
                .skip(1)
                .flatten()
                .find_map(|s| s.as_str().parse().ok())
                .unwrap_or(0)
        }
        let clean = SEASON.replace_all(&name, " ");
        show = NOISE
            .replace_all(&clean, " ")
            .trim_matches([' ', '-', '.', '_'])
            .to_string();
        if !show.is_empty() {
            break;
        }
    }
    if num(&m["episode"]) == 0
        && let Some(c) = NUMBER.captures(&stem)
    {
        m["episode"] = json!(
            c.iter()
                .skip(1)
                .flatten()
                .find_map(|s| s.as_str().parse::<u32>().ok())
                .unwrap_or(0)
        );
        if show.is_empty() {
            show = stem[..c.get(0).unwrap().start()].trim().into();
        }
    }
    if !show.is_empty() {
        m["title"] = json!(show)
    }
    m["show"] = m["title"].clone();
    m["season"] = json!(season.max(1));
}
#[test]
fn nas_series() {
    for (path, name, season, episode, year) in [
        ("大明风华(2019) 4K/01.mp4", "大明风华", 1, 1, "2019"),
        ("庆余年2 4K/02 4K.mkv", "庆余年2", 1, 2, ""),
        (
            "庆余年2 (2024) 1080P/J.f.L.2.S02E03.1080p.DSNP.WEB-DL.AAC.2.0.H.265-BlackTV.mkv.mkv",
            "庆余年2",
            2,
            3,
            "2024",
        ),
        (
            "庆余年/Joy.of.Life.S01E01.WEB-DL.2160p.H265.AAC.mp4",
            "庆余年",
            1,
            1,
            "",
        ),
        (
            "豺狼的日子 - S01/豺狼的日子 - S01E01.mkv",
            "豺狼的日子",
            1,
            1,
            "",
        ),
        ("三体 电视剧4k/Season 2/EP01.mp4", "三体", 2, 1, ""),
        ("三体 电视剧4k/第01集.mp4", "三体", 1, 1, ""),
        ("三体 - S03/E02.mp4", "三体", 3, 2, ""),
    ] {
        let p = Path::new(path);
        let mut m = parse(p.file_stem().unwrap().to_str().unwrap());
        series(p, &mut m);
        assert_eq!(m["show"], name);
        assert_eq!(m["season"], season);
        assert_eq!(m["episode"], episode);
        assert_eq!(m["year"], year);
    }
}
fn active_art(c: &Connection) -> Result<std::collections::HashSet<String>> {
    let mut q = c.prepare("SELECT json_extract(data,'$.art') FROM media UNION SELECT json_extract(edits,'$.customCover') FROM media WHERE json_extract(edits,'$.customCover') IS NOT NULL UNION SELECT json_extract(edits,'$.customBg') FROM media WHERE json_extract(edits,'$.customBg') IS NOT NULL UNION SELECT avatar FROM users WHERE avatar!=''")?;
    Ok(q.query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<_>>()?)
}
#[test]
fn local_art_order() {
    let rank = |x| classify(x, "sample", 1, 0, false).unwrap().1;
    assert!(rank("poster") < rank("folder") && rank("folder") < rank("sample-thumb"));
    assert!(rank("folder") < classify("sample", "sample", 1, 0, true).unwrap().1);
    assert!(rank("backdrop") < rank("fanart") && rank("fanart") < rank("landscape"));
    assert!(rank("season01-poster") < rank("season02-poster"));
    for name in [
        "logo",
        "disc",
        "sample-banner",
        "clearlogo",
        "clearart",
        "character",
    ] {
        assert!(classify(name, "sample", 1, 0, false).is_none())
    }
}
#[test]
fn avatar_migration_and_retention() -> Result<()> {
    let c = Connection::open_in_memory()?;
    c.execute_batch("CREATE TABLE users(id INTEGER PRIMARY KEY,name TEXT,hash TEXT,admin INTEGER,age INTEGER);INSERT INTO users(name) VALUES('kept')")?;
    init(&c)?;
    let token = uid();
    c.execute("UPDATE users SET avatar=? WHERE name='kept'", [&token])?;
    init(&c)?;
    assert!(active_art(&c)?.contains(&token));
    Ok(())
}
