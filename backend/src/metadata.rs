use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
const FIELDS: [&str; 10] = [
    "title",
    "sortTitle",
    "originalTitle",
    "year",
    "genre",
    "age",
    "director",
    "cast",
    "overview",
    "tags",
];
fn patch(v: &V) -> Result<V> {
    let mut out = json!({});
    let mut changed = vec![];
    for key in FIELDS {
        if let Some(x) = v.get(key) {
            let valid = match key {
                "cast" | "tags" => x
                    .as_array()
                    .is_some_and(|a| a.len() <= 250 && a.iter().all(V::is_string)),
                "age" => x.as_i64().is_some_and(|n| (0..=18).contains(&n)),
                "title" => !strval(x).is_empty(),
                _ => x.is_string(),
            };
            if !valid || x.to_string().len() > 65536 {
                return Err(bad("资料字段格式错误"));
            }
            out[key] = x.clone();
            changed.push(key);
        }
    }
    if let Some(locks) = v.get("lockedFields").or_else(|| v.get("locked")) {
        let keys: Vec<String> =
            serde_json::from_value(locks.clone()).map_err(|_| bad("无效锁定字段"))?;
        if keys.iter().any(|k| !FIELDS.contains(&k.as_str())) {
            return Err(bad("无效锁定字段"));
        }
        out["locked"] = json!(keys);
    } else if !changed.is_empty() {
        out["locked"] = json!(changed)
    }
    Ok(out)
}
fn decode(s: &str) -> Result<(Vec<u8>, &'static str)> {
    let bytes = STANDARD.decode(s).map_err(|_| bad("图片编码错误"))?;
    if bytes.len() > 10 * 1024 * 1024 {
        return Err(bad("图片不能超过 10 MB"));
    }
    let fmt = if bytes.starts_with(&[255, 216, 255]) {
        "jpeg_pipe"
    } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "png_pipe"
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        "webp_pipe"
    } else {
        return Err(bad("仅支持 JPEG、PNG、WebP"));
    };
    Ok((bytes, fmt))
}
fn filename(id: &str, bg: bool) -> PathBuf {
    PathBuf::from(format!(
        "/config/art/{id}{}.jpg",
        if bg { "-bg" } else { "" }
    ))
}
struct Temp(PathBuf);
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}
fn convert(source: &Path, v: &V, out: &Path, avatar: bool) -> Result<()> {
    let tmp = Temp(PathBuf::from(format!("/config/art/{}.upload", uid())));
    let mut cmd = Command::new("ffmpeg");
    cmd.args([
        "-nostdin",
        "-v",
        "error",
        "-xerror",
        "-protocol_whitelist",
        "file",
        "-max_pixels",
        "40000000",
    ]);
    if let Some(raw) = v["data"].as_str() {
        let (bytes, fmt) = if avatar {
            avatar_bytes(raw)?
        } else {
            decode(raw)?
        };
        fs::write(&tmp.0, bytes)?;
        cmd.args(["-f", fmt, "-i"]).arg(&tmp.0);
    } else {
        let sec = v["seconds"]
            .as_f64()
            .filter(|n| *n >= 0. && *n < 864000.)
            .ok_or_else(|| bad("抽帧时间错误"))?;
        cmd.args([
            "-ss",
            &sec.to_string(),
            "-format_whitelist",
            scan::FORMATS,
            "-i",
        ])
        .arg(source);
    }
    scan::run(
        cmd.args([
            "-frames:v",
            "1",
            "-vf",
            if avatar {
                "scale=256:256:force_original_aspect_ratio=increase,crop=256:256,setsar=1"
            } else {
                "scale=min(1920\\,iw):-2"
            },
            "-q:v",
            "2",
        ])
        .arg(out),
        35,
    )
    .map_err(|_| bad("图片解码或抽帧失败"))?;
    if !out.is_file() || out.metadata()?.len() == 0 {
        return Err(bad("未找到画面"));
    }
    Ok(())
}
fn clamp_frame_seconds(seconds: f64, duration: f64) -> Result<f64> {
    if !seconds.is_finite() || !(0.0..864000.0).contains(&seconds) {
        return Err(bad("抽帧时间错误"));
    }
    let clamped = if duration.is_finite() && duration > 0.0 {
        let limit = if duration > 1.0 {
            (duration - 0.5).max(0.0)
        } else {
            duration
        };
        seconds.min(limit)
    } else {
        seconds
    };
    Ok((clamped * 10.0).round() / 10.0)
}
pub fn extract_frame(source: &Path, duration: f64, v: &V) -> Result<V> {
    let raw = v["seconds"].as_f64().ok_or_else(|| bad("抽帧时间错误"))?;
    let mut sec = clamp_frame_seconds(raw, duration)?;
    let tmp = Temp(PathBuf::from(format!("/config/art/{}.frame.jpg", uid())));
    let first = convert(source, &json!({ "seconds": sec }), &tmp.0, false);
    if first.is_err() && duration.is_finite() && duration > 2.0 && sec >= duration - 1.5 {
        let fallback = ((duration - 2.0).max(0.0) * 10.0).round() / 10.0;
        if (fallback - sec).abs() > f64::EPSILON {
            sec = fallback;
            convert(source, &json!({ "seconds": sec }), &tmp.0, false)?;
        } else {
            first?;
        }
    } else {
        first?;
    }
    let bytes = fs::read(&tmp.0)?;
    if bytes.is_empty() {
        return Err(bad("未找到画面"));
    }
    if bytes.len() > 10 * 1024 * 1024 {
        return Err(bad("抽帧图片过大"));
    }
    Ok(json!({
        "data": STANDARD.encode(bytes),
        "seconds": sec,
    }))
}
pub fn edit(c: &mut Connection, id: i64, path: &Path, v: &V, art_only: bool) -> Result<()> {
    let mut fields = if art_only { json!({}) } else { patch(v)? };
    let mut pending = vec![];
    for (kind, key) in [("cover", "customCover"), ("bg", "customBg")] {
        let input = if v["kind"] == kind { v } else { &v[kind] };
        if input.is_null() {
            continue;
        }
        let code = uid();
        let file = Temp(filename(&code, kind == "bg"));
        if let Some(idx) = input["local"].as_u64() {
            let candidate = scan::candidates(c, id, path)?
                .into_iter()
                .nth(idx as usize)
                .ok_or_else(denied)?;
            if input["name"]
                != candidate
                    .file
                    .file_name()
                    .unwrap()
                    .to_string_lossy()
                    .as_ref()
            {
                return Err(bad("候选图片已变化，请重新打开编辑器"));
            }
            let fmt = match candidate
                .file
                .extension()
                .unwrap()
                .to_string_lossy()
                .to_ascii_lowercase()
                .as_str()
            {
                "png" => "png_pipe",
                "webp" => "webp_pipe",
                _ => "jpeg_pipe",
            };
            scan::run(
                Command::new("ffmpeg")
                    .args([
                        "-nostdin",
                        "-v",
                        "error",
                        "-xerror",
                        "-protocol_whitelist",
                        "file",
                        "-max_pixels",
                        "40000000",
                        "-f",
                        fmt,
                        "-i",
                    ])
                    .arg(candidate.file)
                    .args([
                        "-frames:v",
                        "1",
                        "-vf",
                        "scale=min(1920\\,iw):-2",
                        "-q:v",
                        "2",
                    ])
                    .arg(&file.0),
                35,
            )
            .map_err(|_| bad("候选图片解码失败"))?;
            if !file.0.is_file() {
                return Err(bad("无效候选图片"));
            }
        } else {
            convert(path, input, &file.0, false)?;
        }
        fields[key] = json!(code);
        pending.push(file);
    }
    if art_only && pending.is_empty() {
        return Err(bad("请选择海报或背景"));
    }
    let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let (lib, show): (i64, Option<String>) = tx.query_row(
        "SELECT lib,json_extract(json_patch(data,edits),'$.show') FROM media WHERE id=?",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let series = v["series"] == true && show.as_deref().is_some_and(|s| !s.is_empty());
    if series && fields.get("title").is_some() {
        fields["show"] = fields["title"].clone();
    }
    let mut q = tx.prepare(
        "SELECT id,edits FROM media WHERE id=? OR (? AND lib=? AND json_extract(json_patch(data,edits),'$.show')=?)",
    )?;
    let targets = q
        .query_map(params![id, series, lib, show], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    drop(q);
    let mut old = std::collections::HashSet::new();
    let changed: Vec<String> = if let Some(keys) = v.get("changedFields") {
        serde_json::from_value(keys.clone()).map_err(|_| bad("无效修改字段"))?
    } else {
        FIELDS
            .iter()
            .filter(|k| fields.get(**k).is_some())
            .map(|k| k.to_string())
            .collect()
    };
    for (target, raw) in targets {
        let mut edits: V = serde_json::from_str(&raw)?;
        let original = edits.clone();
        let protected = |key: &str| {
            original["locked"]
                .as_array()
                .is_some_and(|a| a.iter().any(|x| x == key))
                || original.get("locked").is_none() && original.get(key).is_some()
        };
        for (key, value) in fields.as_object().unwrap() {
            if key == "locked" {
                continue;
            }
            let art = matches!(key.as_str(), "customCover" | "customBg");
            let field = if key == "show" { "title" } else { key.as_str() };
            if target != id && (protected(field) || (!art && !changed.iter().any(|x| x == field))) {
                continue;
            }
            if art && let Some(previous) = edits[key].as_str() {
                old.insert((previous.to_owned(), key == "customBg"));
            }
            edits[key] = value.clone();
        }
        if let Some(locks) = fields["locked"].as_array() {
            if target == id {
                edits["locked"] = json!(locks);
            } else {
                let mut merged = original["locked"].as_array().cloned().unwrap_or_else(|| {
                    FIELDS
                        .iter()
                        .filter(|k| protected(k))
                        .map(|k| json!(k))
                        .collect()
                });
                for key in locks {
                    if changed.iter().any(|x| key == x)
                        && fields.get(strval(key)).is_some()
                        && !merged.contains(key)
                    {
                        merged.push(key.clone());
                    }
                }
                if !merged.is_empty() {
                    edits["locked"] = json!(merged);
                } else if edits != original {
                    edits["locked"] = json!([]);
                }
            }
        }
        if edits == original {
            continue;
        }
        tx.execute(
            "UPDATE media SET edits=? WHERE id=?",
            params![edits.to_string(), target],
        )?;
    }
    tx.commit()?;
    for mut file in pending {
        file.0.clear();
    }
    for (code, bg) in old {
        if code.len()==32&&code.bytes().all(|b|b.is_ascii_hexdigit())&&!c.query_row("SELECT EXISTS(SELECT 1 FROM media WHERE json_extract(edits,'$.customCover')=?1 OR json_extract(edits,'$.customBg')=?1)",[&code],|r|r.get::<_,bool>(0))?{let _=fs::remove_file(filename(&code,bg));}
    }
    Ok(())
}
pub fn diagnostics(c: &Connection, refresh: bool) -> Result<V> {
    static CACHE: Mutex<Option<(Instant, V)>> = Mutex::new(None);
    let mut cached = CACHE.lock().unwrap();
    if !refresh
        && let Some((at, data)) = &*cached
        && at.elapsed() < Duration::from_secs(600)
    {
        return Ok(data.clone());
    }
    let output = scan::run(Command::new("ffmpeg").arg("-version"), 5)?;
    let version = String::from_utf8_lossy(&output);
    let (libs, items): (i64, i64) = c.query_row(
        "SELECT (SELECT count(*) FROM libs),count(*) FROM media",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let cache = scan::art_files(Path::new("/config/art"))?
        .iter()
        .filter(|f| f.path().extension().is_some_and(|x| x == "jpg"))
        .count();
    let mut result = json!({"version":env!("CARGO_PKG_VERSION"),"ffmpeg":version.split_whitespace().nth(2),"arch":std::env::consts::ARCH,"os":std::env::consts::OS,"libs":libs,"items":items,"cache":cache});
    trickplay::probe(&mut result);
    *cached = Some((Instant::now(), result.clone()));
    Ok(result)
}
#[test]
fn field_locks() -> Result<()> {
    let p = patch(&json!({"title":"星","cast":["甲"],"locked":["title"]}))?;
    assert_eq!(p["locked"], json!(["title"]));
    assert!(patch(&json!({"locked":["path"]})).is_err());
    Ok(())
}
#[test]
fn upload_guard() {
    assert!(decode(&STANDARD.encode(b"<script>")).is_err());
    assert_eq!(
        decode(&STANDARD.encode(b"RIFF1234WEBP")).unwrap().1,
        "webp_pipe"
    );
    assert!(decode("!").is_err());
}
fn avatar_bytes(raw: &str) -> Result<(Vec<u8>, &'static str)> {
    const LIMIT: usize = 5 * 1024 * 1024;
    if raw.len() > LIMIT.div_ceil(3) * 4 {
        return Err(bad("头像不能超过 5 MB"));
    }
    let decoded = decode(raw)?;
    if decoded.0.len() > LIMIT {
        return Err(bad("头像不能超过 5 MB"));
    }
    Ok(decoded)
}
pub fn avatar(c: &mut Connection, user: &api::User, v: &V) -> Result<()> {
    let target = v["id"].as_i64().unwrap_or(user.id);
    if target != user.id && !user.admin {
        return Err(denied());
    }
    let mut token = String::new();
    let mut pending = None;
    if v["clear"] != true {
        if !v["data"].is_string() {
            return Err(bad("请选择头像文件"));
        }
        token = uid();
        let file = Temp(PathBuf::from(format!("/config/art/avatar-{token}.jpg")));
        convert(Path::new(""), v, &file.0, true)?;
        pending = Some(file);
    }
    let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let old: String = tx
        .query_row(
            "SELECT avatar FROM users WHERE id=? AND (id=? OR admin=0)",
            params![target, user.id],
            |r| r.get(0),
        )
        .optional()?
        .ok_or_else(denied)?;
    tx.execute(
        "UPDATE users SET avatar=? WHERE id=?",
        params![token, target],
    )?;
    tx.commit()?;
    if let Some(mut file) = pending {
        file.0.clear()
    }
    if old.len() == 32 && old.bytes().all(|b| b.is_ascii_hexdigit()) {
        let _ = fs::remove_file(format!("/config/art/avatar-{old}.jpg"));
    }
    Ok(())
}
#[test]
fn frame_time_clamping() -> Result<()> {
    assert_eq!(clamp_frame_seconds(12.34, 120.0)?, 12.3);
    assert_eq!(clamp_frame_seconds(120.0, 120.0)?, 119.5);
    assert_eq!(clamp_frame_seconds(0.8, 0.8)?, 0.8);
    assert_eq!(clamp_frame_seconds(25.0, 0.0)?, 25.0);
    assert!(clamp_frame_seconds(-1.0, 120.0).is_err());
    assert!(clamp_frame_seconds(f64::NAN, 120.0).is_err());
    assert!(clamp_frame_seconds(900000.0, 120.0).is_err());
    Ok(())
}
#[test]
fn avatar_upload_limits() {
    assert!(avatar_bytes("not-an-image").is_err());
    assert!(avatar_bytes(&"A".repeat(7_000_000)).is_err());
    assert_eq!(
        avatar_bytes(&STANDARD.encode([255, 216, 255])).unwrap().1,
        "jpeg_pipe"
    );
}

#[test]
fn series_protects_episode_locks_and_matches_edited_show() -> Result<()> {
    let mut c = Connection::open_in_memory()?;
    crate::init(&c)?;
    c.execute_batch("INSERT INTO libs VALUES(1,'TV','tv','[]')")?;
    for (id, edits) in [
        (1, json!({"overview":"独立简介","locked":["overview"]})),
        (2, json!({"genre":"自定义","locked":["genre"]})),
        (3, json!({})),
    ] {
        c.execute("INSERT INTO media(id,lib,path,data,edits) VALUES(?,1,?,?,?)",params![id,id.to_string(),json!({"kind":"tv","show":id.to_string()}).to_string(),json!({"show":"改名","overview":edits["overview"],"genre":edits["genre"],"locked":edits["locked"]}).to_string()])?;
    }
    edit(
        &mut c,
        1,
        Path::new(""),
        &json!({"series":true,"title":"新名","genre":"科幻","overview":"独立简介","changedFields":["title","genre"],"lockedFields":["title","genre","overview"]}),
        false,
    )?;
    let edits = api::rows(&mut c.prepare("SELECT edits FROM media ORDER BY id")?, [])?;
    assert_eq!(edits[1]["genre"], "自定义");
    assert_eq!(edits[1]["show"], "新名");
    assert_eq!(edits[2]["genre"], "科幻");
    assert!(edits[2]["overview"].is_null());
    assert_eq!(edits[2]["locked"], json!(["title", "genre"]));
    Ok(())
}
