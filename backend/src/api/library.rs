use super::*;

fn library(c: &mut Connection, v: &V) -> Result<i64> {
    let name = strval(&v["name"]);
    let kind = strval(&v["kind"]);
    let roots: Vec<String> =
        serde_json::from_value(v["roots"].clone()).map_err(|_| bad("请指定媒体目录"))?;
    if name.is_empty() || roots.is_empty() || !matches!(kind, "movie" | "tv" | "music" | "photo") {
        return Err(bad("媒体库信息不完整"));
    }
    let roots = roots
        .iter()
        .map(|r| scan::root(Path::new(r)).map(|p| p.to_string_lossy().into_owned()))
        .collect::<Result<Vec<_>>>()?;
    let id = num(&v["id"]);
    let encoded = json!(roots).to_string();
    if id == 0 {
        c.execute(
            "INSERT INTO libs(name,kind,roots) VALUES(?,?,?)",
            params![name, kind, encoded],
        )?;
        return Ok(c.last_insert_rowid());
    } else {
        let tx = c.transaction()?;
        let old: String = tx.query_row(
            "SELECT roots FROM libs WHERE id=? AND kind=?",
            params![id, kind],
            |r| r.get(0),
        )?;
        if old != encoded {
            let mut q = tx.prepare("SELECT path FROM media WHERE lib=?")?;
            for row in q.query_map([id], |r| r.get::<_, String>(0))? {
                let path = row?;
                if !roots.iter().any(|r| Path::new(&path).starts_with(r)) {
                    tx.execute(
                        "DELETE FROM media WHERE path=? AND lib=?",
                        params![path, id],
                    )?;
                }
            }
        }
        tx.execute(
            "UPDATE libs SET name=?,roots=? WHERE id=?",
            params![name, encoded, id],
        )?;
        tx.commit()?;
    }
    Ok(id)
}

pub(super) fn manage(app: &Server, c: &mut Connection, u: &User, op: &str, v: &V) -> Result<()> {
    let id = num(&v["id"]);
    u.require_admin()?;
    let watch_changed = op == "settings" && Settings::update(c, v)?;
    if op == "refresh" {
        let (path, _) = media(c, u, id)?;
        scan::refresh(c, id, &path)?;
        return Ok(());
    }
    if op == "rebuild" {
        c.execute("REPLACE INTO settings VALUES('revision',?)", [uid()])?;
    }
    let target = match op {
        "library" => library(c, v)?,
        "scan" => id,
        _ => 0,
    };
    if op == "removeLibrary" {
        c.execute("DELETE FROM libs WHERE id=?", [id])?;
    }
    if watch_changed || matches!(op, "library" | "removeLibrary") {
        app.trigger.reconfigure();
    }
    app.trigger.request(target);

    Ok(())
}
