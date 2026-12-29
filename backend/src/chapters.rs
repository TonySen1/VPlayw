use super::*;
use std::sync::LazyLock;
use tokio::sync::{Mutex as AsyncMutex, Semaphore};

const ROOT: &str = "/config/art/chapters";
static SLOTS: Semaphore = Semaphore::const_new(2);
// Serialize identical cache misses before taking one of the two FFmpeg slots.
static LOCKS: [AsyncMutex<()>; 64] = [const { AsyncMutex::const_new(()) }; 64];
static PROBES: [Mutex<()>; 16] = [const { Mutex::new(()) }; 16];

fn seconds(value: &V) -> Option<f64> {
    value
        .as_f64()
        .or_else(|| value.as_str()?.parse().ok())
        .filter(|x| x.is_finite() && *x >= 0.)
}

pub fn parse(info: &V, duration: f64) -> V {
    let mut entries: Vec<_> = info["chapters"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|ch| {
            let start = seconds(&ch["start_time"])?;
            if duration > 0. && start >= duration {
                return None;
            }
            let title = ch["tags"]["title"]
                .as_str()
                .or_else(|| ch["tags"]["TITLE"].as_str())
                .unwrap_or("")
                .trim();
            Some((start, seconds(&ch["end_time"]), title))
        })
        .collect();
    entries.sort_by(|a, b| a.0.total_cmp(&b.0));
    entries.dedup_by(|a, b| a.0 == b.0);
    static PLACEHOLDER: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"(?i)^chapter[\s_-]*\d+$").unwrap());
    let mut result = vec![];
    for (i, &(start, end, title)) in entries.iter().enumerate() {
        let limit = entries.get(i + 1).map_or(duration, |next| next.0);
        let end = end
            .filter(|&t| t > start && (limit <= start || t <= limit))
            .unwrap_or(limit.max(start));
        let title = if title.is_empty() || PLACEHOLDER.is_match(title) {
            format!("章节 {}", i + 1)
        } else {
            title.to_owned()
        };
        result.push(json!({"start":start,"end":end,"title":title}));
    }
    V::Array(result)
}

#[derive(serde::Serialize, serde::Deserialize)]
pub struct Chapters {
    pub list: V,
    transfer: String,
}

fn store(file: &Path, data: &[u8]) -> Result<()> {
    fs::create_dir_all(ROOT)?;
    let tmp = file.with_added_extension("tmp");
    fs::write(&tmp, data)?;
    fs::rename(tmp, file)?;
    Ok(())
}

pub fn list(file: &Path, m: &V, key: &str) -> Result<Chapters> {
    if !matches!(strval(&m["kind"]), "movie" | "tv") {
        return Err(denied());
    }
    if m["chapters"].is_array() {
        return Ok(Chapters {
            list: m["chapters"].clone(),
            transfer: strval(&m["color_transfer"]).into(),
        });
    }
    // Legacy records use a stamp-scoped sidecar until the next library scan.
    let cache = Path::new(ROOT).join(format!("{key}.json"));
    let _guard = PROBES[key.bytes().map(usize::from).sum::<usize>() % PROBES.len()]
        .lock()
        .unwrap();
    if let Ok(bytes) = fs::read(&cache)
        && let Ok(data) = serde_json::from_slice(&bytes)
    {
        return Ok(data);
    }
    let stream = m["videoIndex"]
        .as_u64()
        .map_or_else(|| "V:0".into(), |i| i.to_string());
    let raw = scan::run(
        Command::new("ffprobe")
            .args([
                "-v",
                "error",
                "-protocol_whitelist",
                "file",
                "-format_whitelist",
                scan::FORMATS,
                "-select_streams",
                &stream,
                "-show_chapters",
                "-show_entries",
                "stream=color_transfer:chapter=start_time,end_time:chapter_tags=title",
                "-of",
                "json",
            ])
            .arg(file),
        15,
    )?;
    let info: V = serde_json::from_slice(&raw)?;
    let data = Chapters {
        list: parse(&info, m["duration"].as_f64().unwrap_or_default()),
        transfer: strval(&info["streams"][0]["color_transfer"]).into(),
    };
    let _ = store(&cache, &serde_json::to_vec(&data)?);
    Ok(data)
}

fn frame(file: &Path, m: &V, start: f64, transfer: &str) -> Result<Vec<u8>> {
    let mut filter =
        "scale=320:180:force_original_aspect_ratio=decrease:force_divisible_by=2".to_string();
    if matches!(transfer, "smpte2084" | "arib-std-b67") {
        filter.push_str(&format!(",format=yuv420p10le,zscale=transferin={transfer}:primariesin=bt2020:matrixin=bt2020nc:primaries=bt2020:transfer=linear:npl=100,format=gbrpf32le,zscale=primaries=bt709,tonemap=hable:desat=2,zscale=transfer=bt709:matrix=bt709:range=limited:dither=ordered,format=yuv420p"));
    }
    filter.push_str(",pad=320:180:(ow-iw)/2:(oh-ih)/2,setsar=1");
    let video = m["videoIndex"]
        .as_u64()
        .map_or_else(|| "0:V:0".into(), |i| format!("0:{i}"));
    let bytes = scan::run(
        Command::new("ffmpeg")
            .args([
                "-nostdin",
                "-v",
                "error",
                "-threads",
                "2",
                "-filter_threads",
                "1",
                "-ss",
                &start.to_string(),
                "-protocol_whitelist",
                "file",
                "-format_whitelist",
                scan::FORMATS,
                "-i",
            ])
            .arg(file)
            .args([
                "-map",
                &video,
                "-an",
                "-sn",
                "-vf",
                &filter,
                "-frames:v",
                "1",
                "-q:v",
                "3",
                "-c:v",
                "mjpeg",
                "-f",
                "image2pipe",
                "pipe:1",
            ]),
        25,
    )?;
    if bytes.is_empty() {
        return Err(bad("章节抽帧失败"));
    }
    Ok(bytes)
}

pub async fn image(
    State(app): State<App>,
    Param((id, index)): Param<(i64, usize)>,
    headers: HeaderMap,
    uri: axum::http::Uri,
) -> Result<Response> {
    let (file, m, roots, key) = tokio::task::spawn_blocking(move || -> Result<_> {
        let c = db()?;
        let u = api::auth(&app, &headers, &c)?;
        let (file, m, roots) = api::record(&c, &u, id)?;
        Ok((file, m, roots, trickplay::key(&c, id)?))
    })
    .await??;
    let guard = LOCKS[(id as usize).wrapping_add(index) % LOCKS.len()]
        .lock()
        .await;
    let path = Path::new(ROOT).join(format!("{key}-{index}.jpg"));
    let bytes = if let Ok(bytes) = tokio::fs::read(&path).await {
        bytes
    } else {
        let permit = SLOTS.acquire().await.map_err(|_| denied())?;
        tokio::task::spawn_blocking(move || -> Result<_> {
            let _locks = (guard, permit);
            let file = scan::safe_file(
                Path::new(&file),
                &serde_json::from_str::<Vec<String>>(&roots)?,
            )?;
            let data = list(&file, &m, &key)?;
            let start = data
                .list
                .get(index)
                .and_then(|ch| seconds(&ch["start"]))
                .ok_or_else(denied)?;
            let bytes = frame(&file, &m, start, &data.transfer)?;
            let _ = store(&path, &bytes);
            Ok(bytes)
        })
        .await??
    };
    Ok((
        [
            ("content-type", "image/jpeg"),
            ("cache-control", play::cache_control(&uri)),
        ],
        bytes,
    )
        .into_response())
}

fn cache_key(name: &str) -> Option<(i64, &str)> {
    let (stem, ext) = name.rsplit_once('.')?;
    let key = match ext {
        "json" => stem,
        "jpg" => {
            let (key, index) = stem.rsplit_once('-')?;
            index.parse::<usize>().ok()?;
            key
        }
        _ => return None,
    };
    let (id, hash) = key.split_once('-')?;
    if hash.len() != 16 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some((id.parse().ok()?, key))
}

pub fn clean(c: &Connection) -> Result<()> {
    let Ok(dir) = fs::read_dir(ROOT) else {
        return Ok(());
    };
    let mut current = HashMap::new();
    for f in dir.flatten() {
        let name = f.file_name();
        let Some(name) = name.to_str() else { continue };
        let temp = name.strip_suffix(".tmp");
        let Some((id, key)) = cache_key(temp.unwrap_or(name)) else {
            continue;
        };
        if temp.is_some() {
            if f.metadata()
                .and_then(|m| m.modified())
                .is_ok_and(|t| t.elapsed().is_ok_and(|d| d.as_secs() > 3600))
            {
                let _ = fs::remove_file(f.path());
            }
            continue;
        }
        let active = current
            .entry(id)
            .or_insert_with(|| trickplay::key(c, id).ok());
        if active.as_deref() != Some(key) {
            let _ = fs::remove_file(f.path());
        }
    }
    Ok(())
}

#[test]
fn chapter_metadata() {
    let data = parse(
        &json!({"chapters":[
            {"start_time":"12.5","tags":{"title":" Finale "}},
            {"start_time":"0.1","end_time":"15","tags":{"title":"Chapter 01"}},
            {"start_time":8},{"start_time":8},{"start_time":"NaN"},{"start_time":31}
        ]}),
        30.,
    );
    assert_eq!(
        data,
        json!([{"start":0.1,"end":8.0,"title":"章节 1"},{"start":8.0,"end":12.5,"title":"章节 2"},{"start":12.5,"end":30.0,"title":"Finale"}])
    );
    assert_eq!(parse(&json!({}), 10.), json!([]));
}
#[test]
fn chapter_paths() {
    assert_eq!(
        cache_key("3-0123456789abcdef-23.jpg"),
        Some((3, "3-0123456789abcdef"))
    );
    for invalid in [
        "../3-0123456789abcdef-23.jpg",
        "3-0123456789abcdef-2.exe",
        "3-0123456789abcdef-a.jpg",
        "3-abc.json",
    ] {
        assert!(cache_key(invalid).is_none());
    }
}
