use super::*;
use regex::Regex;
use std::collections::{HashSet, VecDeque};
use std::{io::Read, process::Stdio, sync::LazyLock, thread};
use wait_timeout::ChildExt;

mod art;
mod names;
mod probe;
mod providers;
mod sidecars;
#[cfg(test)]
mod tests;
mod watcher;

use art::{active_art, clean_art, ensure_art};
pub use art::{art_files, art_path};
use names::{parse, series};
use probe::inspect;
pub use probe::{FORMATS, ensure_color};
use providers::{nfo, tmdb};
pub use sidecars::candidates;
use sidecars::{Sidecars, bg_rank, subtitle_ext};
pub use watcher::{Queue, start};

#[derive(Default, serde::Serialize)]
pub struct Status {
    running: bool,
    finished: i64,
    warnings: Vec<String>,
    count: usize,
}
fn ignored(name: &std::ffi::OsStr) -> bool {
    let name = name.to_string_lossy();
    ["@eaDir", "#recycle", ".Recycle.Bin", ".DS_Store"]
        .iter()
        .any(|n| name.eq_ignore_ascii_case(n))
        || name
            .get(..6)
            .is_some_and(|p| p.eq_ignore_ascii_case(".Trash"))
}

fn ignored_path(path: &Path) -> bool {
    path.iter().any(ignored)
}

pub fn root(p: &Path) -> Result<PathBuf> {
    let p = p
        .canonicalize()
        .map_err(|_| bad("无法读取目录，请检查 /media 挂载"))?;
    if ignored_path(&p) || !p.is_dir() || !p.starts_with("/media") {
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
        &ScanConfig::read(c)?,
        &HashMap::new(),
        &mut warnings,
    )?;
    for warning in warnings {
        eprintln!("{warning}")
    }
    Ok(())
}
struct ScanConfig {
    key: String,
    revision: String,
    language: String,
}
impl ScanConfig {
    fn read(c: &Connection) -> Result<Self> {
        Ok(Self {
            key: setting(c, "tmdb")?,
            revision: setting(c, "revision")?,
            language: Settings::read(c)?.language,
        })
    }
}
struct Existing {
    id: i64,
    stamp: String,
    code: String,
    reuse: bool,
}
fn sync_one(
    c: &Connection,
    sidecars: &mut Sidecars,
    l: &V,
    path: &Path,
    config: &ScanConfig,
    existing: &HashMap<String, Existing>,
    warnings: &mut Vec<String>,
) -> Result<()> {
    let roots: Vec<String> = serde_json::from_value(l["roots"].clone())?;
    let p = safe_file(path, &roots)?;
    let (mut side, images) = sidecars.find(&p, &roots, l["kind"] == "tv", false)?;
    if l["kind"] == "movie" && sidecars.directory(p.parent().unwrap())?.videos == 1 {
        let mut seen: HashSet<_> = side.iter().cloned().collect();
        for file in sidecars.movie_subtitles(p.parent().unwrap())? {
            if seen.insert(file.clone()) && safe_file(&file, &roots).is_ok() {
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
    let mut stamp = format!("v8:{}", config.revision);
    for file in std::iter::once(&p).chain(&side) {
        let meta = file.metadata()?;
        stamp.push_str(&format!("{file:?}{}{:?}", meta.len(), meta.modified()?));
    }
    if let Some(old) = existing.get(filename.as_ref()).filter(|x| x.stamp == stamp) {
        if !old.code.is_empty()
            && (!art_path(&old.code, false)?.is_file()
                || !old.reuse && !art_path(&old.code, true)?.is_file())
        {
            // Do not re-probe or write back metadata when only the derived files are missing.
            let mut data: V = c.query_row(
                "SELECT data FROM media WHERE id=? AND stamp=?",
                params![old.id, stamp],
                |r| r.get(0),
            )?;
            ensure_art(
                &p,
                &mut data,
                &side,
                &config.key,
                &config.language,
                warnings,
            )?;
            if !old.reuse && data["reuseCover"] == true {
                c.execute("UPDATE media SET data=json_set(data,'$.reuseCover',json('true')) WHERE id=? AND stamp=?",params![old.id,stamp])?;
            }
        }
        return Ok(());
    }
    let data = inspect(
        &p,
        strval(&l["kind"]),
        &config.key,
        &side,
        warnings,
        &config.language,
    )?;
    c.execute("INSERT INTO media(lib,path,stamp,data) SELECT id,?,?,? FROM libs WHERE id=? AND roots=? ON CONFLICT(lib,path) DO UPDATE SET stamp=excluded.stamp,data=excluded.data,edits=CASE WHEN json_type(edits,'$.locked') IS NULL THEN edits ELSE (SELECT json_group_object(key,json(CASE WHEN type='array' THEN value ELSE json_quote(value) END)) FROM json_each(edits) WHERE key IN ('locked','customCover','customBg') OR (key='show' AND 'title' IN (SELECT value FROM json_each(edits,'$.locked'))) OR key IN (SELECT value FROM json_each(edits,'$.locked'))) END",params![filename,stamp,data.to_string(),id,l["roots"].to_string()])?;
    Ok(())
}
fn scan_library(
    c: &Connection,
    config: &ScanConfig,
    s: &mut Status,
    lib: &V,
    resolve: impl Fn(&Path) -> Result<PathBuf>,
    mut checkpoint: impl FnMut(&mut Status) -> Result<()>,
) -> Result<()> {
    let id = num(&lib["id"]);
    let existing=c.prepare("SELECT path,id,coalesce(stamp,''),coalesce(data->>'art',''),coalesce(data->>'reuseCover',0) FROM media WHERE lib=?")?
        .query_map([id], |r| Ok((r.get::<_,String>(0)?,Existing{id:r.get(1)?,stamp:r.get(2)?,code:r.get(3)?,reuse:r.get(4)?})))?
        .collect::<rusqlite::Result<HashMap<_,_>>>()?;
    let roots: Vec<String> = serde_json::from_value(lib["roots"].clone())?;
    let mut sidecars = Sidecars::default();
    let mut complete = !roots.is_empty();
    let mut found = HashSet::new();
    for folder in roots {
        let Ok(dir) = resolve(Path::new(&folder)) else {
            s.warnings.push(format!("{folder} 不可读，请检查挂载"));
            complete = false;
            continue;
        };
        let mut stack = vec![dir.clone()];
        let mut any = false;
        while let Some(folder) = stack.pop() {
            checkpoint(s)?;
            let Ok(index) = sidecars.directory(&folder) else {
                complete = false;
                s.warnings.push(format!("无法遍历 {}", folder.display()));
                continue;
            };
            stack.extend(index.dirs.iter().cloned());
            for path in &index.files {
                if !matches_kind(path, strval(&lib["kind"])) {
                    continue;
                }
                any = true;
                if !found.insert(path.to_string_lossy().into_owned()) {
                    continue;
                }
                checkpoint(s)?;
                if let Err(err) = sync_one(
                    c,
                    &mut sidecars,
                    lib,
                    path,
                    config,
                    &existing,
                    &mut s.warnings,
                ) {
                    complete = false;
                    s.warnings.push(format!("{} {}", path.display(), err.1));
                } else {
                    s.count += 1;
                }
                s.warnings.truncate(100);
            }
        }
        if !any && existing.keys().any(|p| Path::new(p).starts_with(&dir)) {
            complete = false;
            s.warnings
                .push(format!("{} 原有媒体，当前为空，请检查挂载", dir.display()));
        }
    }
    checkpoint(s)?;
    reconcile(c, lib, &existing, &found, complete, s)
}
fn reconcile(
    c: &Connection,
    lib: &V,
    existing: &HashMap<String, Existing>,
    found: &HashSet<String>,
    complete: bool,
    s: &mut Status,
) -> Result<()> {
    let id = num(&lib["id"]);
    let previous: usize = c
        .query_row("SELECT total FROM scan_counts WHERE lib=?", [id], |r| {
            r.get(0)
        })
        .optional()?
        .unwrap_or(existing.len());
    let missing: Vec<_> = existing
        .iter()
        .filter(|(p, _)| !found.contains(*p))
        .map(|(_, x)| x.id)
        .collect();
    let tx = rusqlite::Transaction::new_unchecked(c, rusqlite::TransactionBehavior::Immediate)?;
    if !tx
        .prepare("SELECT 1 FROM libs WHERE id=? AND roots=?")?
        .exists(params![id, lib["roots"].to_string()])?
    {
        return Ok(());
    }
    if !complete
        || (previous > 0 || !existing.is_empty()) && found.is_empty()
        || existing.len() >= 10 && missing.len() * 2 >= existing.len()
        || previous >= 10 && found.len() * 2 <= previous
    {
        s.warnings.insert(0,format!("{} 扫描异常（上次 {previous}，本次 {}，缺失 {}），已暂停自动删除，保留媒体和观看进度，请检查 NAS 挂载",strval(&lib["name"]),found.len(),missing.len()));
        tx.execute(
            "DELETE FROM missing WHERE media IN (SELECT id FROM media WHERE lib=?)",
            [id],
        )?;
    } else {
        // Only ids missing on two consecutive complete, healthy scans may cascade.
        let ids = json!(missing).to_string();
        tx.execute("DELETE FROM media WHERE lib=? AND id IN (SELECT media FROM missing) AND id IN (SELECT value FROM json_each(?))",params![id,ids])?;
        tx.execute(
            "DELETE FROM missing WHERE media IN (SELECT id FROM media WHERE lib=?)",
            [id],
        )?;
        tx.execute("INSERT INTO missing SELECT id FROM media WHERE lib=? AND id IN (SELECT value FROM json_each(?))",params![id,ids])?;
        tx.execute(
            "REPLACE INTO scan_counts VALUES(?,?)",
            params![id, found.len()],
        )?;
    }
    tx.commit()?;
    Ok(())
}

fn scan(s: &mut Status, only: i64, queue: &Queue) -> Result<()> {
    let _guard = backup::ACCESS.blocking_read();
    let c = db()?;
    let config = ScanConfig::read(&c)?;
    let mut libs = api::libraries(&c)?;
    libs.retain(|lib| only == 0 || num(&lib["id"]) == only);
    let populated = c
        .prepare("SELECT DISTINCT lib FROM media")?
        .query_map([], |row| row.get::<_, i64>(0))?
        .collect::<rusqlite::Result<HashSet<_>>>()?;
    libs.sort_by_key(|lib| populated.contains(&num(&lib["id"])));
    let mut visited = HashSet::new();
    for lib in libs {
        queue.checkpoint()?;
        let current = num(&lib["id"]);
        if !visited.insert(current) {
            continue;
        }
        scan_library(&c, &config, s, &lib, root, |s| {
            queue.checkpoint()?;
            if let Some(id) = queue.priority(current)
                && let Some(next) = api::libraries(&c)?.iter().find(|l| num(&l["id"]) == id)
            {
                visited.insert(id);
                scan_library(&c, &ScanConfig::read(&c)?, s, next, root, |_| {
                    queue.checkpoint()
                })?;
            }
            Ok(())
        })?;
    }
    queue.checkpoint()?;
    trickplay::clean(&c)?;
    chapters::clean(&c)?;
    clean_art(
        Path::new("/config/art"),
        &active_art(&c)?,
        Duration::from_secs(3600),
    )
}
