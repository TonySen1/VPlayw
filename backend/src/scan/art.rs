use super::*;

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
pub fn art_path(code: &str, bg: bool) -> Result<PathBuf> {
    art_in(Path::new("/config/art"), code, bg)
}
fn art_in(root: &Path, code: &str, bg: bool) -> Result<PathBuf> {
    if code.len() != 32 || !code.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(denied());
    }
    let name = format!("{code}{}.jpg", if bg { "-bg" } else { "" });
    let shard = root.join(&code[..2]).join(&name);
    let flat = root.join(name);
    if shard.try_exists()? || !flat.try_exists()? {
        Ok(shard)
    } else {
        Ok(flat)
    }
}

pub(super) fn ensure_art(
    p: &Path,
    m: &mut V,
    side: &[PathBuf],
    key: &str,
    language: &str,
    warnings: &mut Vec<String>,
) -> Result<()> {
    let code = strval(&m["art"]);
    let art = art_path(code, false)?;
    let bg = art_path(code, true)?;
    let kind = strval(&m["kind"]).to_owned();
    let kind = kind.as_str();
    if art.is_file() && (bg.is_file() || kind == "music" && m["reuseCover"] == true) {
        return Ok(());
    }
    fs::create_dir_all(Path::new("/config/art").join(&code[..2]))?;
    let duration = m["duration"].as_f64().unwrap_or_default();
    let stem = p.file_stem().unwrap().to_string_lossy();
    for path in side {
        if matches!(extension(path).as_str(), "jpg" | "jpeg" | "png" | "webp") && kind != "photo" {
            let base = path.file_stem().unwrap().to_string_lossy().to_lowercase();
            let dest = if bg_rank(&base, &stem.to_lowercase()).is_some() {
                &bg
            } else {
                &art
            };
            if !dest.exists() && !image(path, dest, if dest == &bg { "1280" } else { "800" }, false)
            {
                let _ = fs::remove_file(dest);
            }
        }
    }
    if !key.is_empty()
        && matches!(kind, "movie" | "tv")
        && tmdb(key, m, &art, &bg, language).is_none()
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
    if !bg.exists() && kind == "music" {
        m["reuseCover"] = json!(true);
    } else if !bg.exists() && !image(p, &bg, frame_size, duration > 2.) {
        fs::copy(&art, &bg)?;
    }
    Ok(())
}
pub(super) fn clean_art(root: &Path, active: &HashSet<String>, grace: Duration) -> Result<()> {
    for e in art_files(root)? {
        let name = e.file_name();
        let n = name.to_string_lossy();
        let n = n.strip_prefix("avatar-").unwrap_or(&n);
        if let Some(code) = n.get(..32)
            && code.bytes().all(|b| b.is_ascii_hexdigit())
            && !active.contains(code)
            && e.metadata()
                .and_then(|x| x.modified())
                .is_ok_and(|x| x.elapsed().is_ok_and(|d| d >= grace))
            && matches!(&n[32..], ".jpg" | "-bg.jpg")
            && let Err(e) = fs::remove_file(e.path())
        {
            eprintln!("图片清理失败: {e}")
        }
    }
    Ok(())
}
pub fn art_files(root: &Path) -> Result<Vec<fs::DirEntry>> {
    let mut files = vec![];
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if entry.file_type()?.is_dir()
            && name.len() == 2
            && name.bytes().all(|b| b.is_ascii_hexdigit())
        {
            for child in fs::read_dir(entry.path())? {
                let child = child?;
                if child.file_type()?.is_file() {
                    files.push(child);
                }
            }
        } else if entry.file_type()?.is_file() {
            files.push(entry);
        }
    }
    Ok(files)
}
pub(super) fn active_art(c: &Connection) -> Result<std::collections::HashSet<String>> {
    let mut q = c.prepare("SELECT json_extract(data,'$.art') FROM media WHERE json_extract(data,'$.art') IS NOT NULL UNION SELECT json_extract(edits,'$.customCover') FROM media WHERE json_extract(edits,'$.customCover') IS NOT NULL UNION SELECT json_extract(edits,'$.customBg') FROM media WHERE json_extract(edits,'$.customBg') IS NOT NULL UNION SELECT avatar FROM users WHERE avatar!=''")?;
    Ok(q.query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<_>>()?)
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

#[test]
fn art_layout_compatibility() -> Result<()> {
    let dir = std::env::temp_dir().join(uid());
    let code = uid();
    fs::create_dir_all(dir.join(&code[..2]))?;
    let shard = art_in(&dir, &code, false)?;
    let flat = dir.join(format!("{code}.jpg"));
    fs::write(&flat, "legacy")?;
    assert_eq!(art_in(&dir, &code, false)?, flat);
    fs::write(&shard, "new")?;
    assert_eq!(art_in(&dir, &code, false)?, shard);
    assert_eq!(art_files(&dir)?.len(), 2);
    assert!(art_in(&dir, "../escape", true).is_err());
    let orphan = uid();
    let stale = dir.join(format!("{orphan}.jpg"));
    let stale_shard = shard.parent().unwrap().join(format!("{orphan}-bg.jpg"));
    fs::write(&stale, "old")?;
    fs::write(&stale_shard, "old")?;
    clean_art(&dir, &HashSet::from([code]), Duration::ZERO)?;
    assert!(shard.is_file() && flat.is_file());
    assert!(!stale.exists() && !stale_shard.exists());
    fs::remove_dir_all(dir)?;
    Ok(())
}
