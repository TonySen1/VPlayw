use super::*;
use axum::body::Bytes;
use rusqlite::{TransactionBehavior, backup::Backup};
use tower::ServiceExt;
const DIR: &str = "/config/backups";
const TABLES: [&str; 6] = ["settings", "users", "libs", "media", "progress", "lists"];
pub static ACCESS: std::sync::RwLock<()> = std::sync::RwLock::new(());
static LOCK: Mutex<()> = Mutex::new(());
fn path(name: &str) -> Result<PathBuf> {
    if !regex::Regex::new(r"^(full|before|config)-[0-9]{10}-[a-f0-9]{32}\.(db|json)$")
        .unwrap()
        .is_match(name)
    {
        return Err(bad("无效备份名"));
    }
    Ok(Path::new(DIR).join(name))
}
struct Temp(PathBuf);
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}
fn export(c: &Connection) -> Result<V> {
    let lists=api::rows(&mut c.prepare("SELECT json_object('id',id,'user',user,'kind',kind,'name',name,'items',json(items)) FROM lists")?,[])?;
    let progress=api::rows(&mut c.prepare("SELECT json_object('user',user,'media',media,'pos',pos,'watched',watched,'updated',updated) FROM progress")?,[])?;
    Ok(
        json!({"format":"VPlayw-1","settings":Settings::read(c)?,"libs":api::libraries(c)?,"lists":lists,"progress":progress}),
    )
}
fn create(c: &Connection, kind: &str, art: bool) -> Result<String> {
    fs::create_dir_all(DIR)?;
    let name = format!(
        "{kind}-{}-{}.{}",
        now(),
        uid(),
        if kind == "config" { "json" } else { "db" }
    );
    let tmp = Temp(Path::new(DIR).join(uid()));
    if kind == "config" {
        let tx = c.unchecked_transaction()?;
        fs::write(&tmp.0, export(&tx)?.to_string())?;
    } else {
        let mut dst = Connection::open(&tmp.0)?;
        Backup::new(c, &mut dst)?.run_to_completion(128, Duration::from_millis(2), None)?;
        dst.execute_batch("pragma journal_mode=delete")?;
        if art {
            let tx = dst.transaction()?;
            tx.execute_batch("CREATE TABLE images(name TEXT PRIMARY KEY,body BLOB)")?;
            {
                let mut names=tx.prepare("SELECT 'avatar-'||avatar||'.jpg' FROM users WHERE avatar!='' UNION SELECT (edits->>'customCover')||'.jpg' FROM media WHERE edits->>'customCover' IS NOT NULL UNION SELECT (edits->>'customBg')||'-bg.jpg' FROM media WHERE edits->>'customBg' IS NOT NULL")?;
                for row in names.query_map([], |r| r.get::<_, String>(0))? {
                    let n = row?;
                    if let Ok(p) = art_path(&n)
                        && p.is_file()
                    {
                        tx.execute("INSERT INTO images VALUES(?,?)", params![n, fs::read(p)?])?;
                    }
                }
            }
            tx.commit()?;
        }
    }
    fs::rename(&tmp.0, path(&name)?)?;
    Ok(name)
}
fn art_path(n: &str) -> Result<PathBuf> {
    if !regex::Regex::new(r"^(avatar-)?[0-9a-f]{32}(-bg)?\.jpg$")
        .unwrap()
        .is_match(n)
    {
        return Err(bad("图片名无效"));
    }
    Ok(Path::new("/config/art").join(n))
}
pub fn manage(c: &Connection, v: &V) -> Result<V> {
    let _lock = LOCK.lock().unwrap();
    fs::create_dir_all(DIR)?;
    match strval(&v["action"]) {
        "create" => {
            create(
                c,
                if v["config"] == true {
                    "config"
                } else {
                    "full"
                },
                v["art"] == true,
            )?;
        }
        "delete" => fs::remove_file(path(strval(&v["name"]))?)?,
        "" => (),
        _ => return Err(bad("无效操作")),
    }
    let mut files = vec![];
    for entry in fs::read_dir(DIR)?.flatten() {
        let n = entry.file_name().to_string_lossy().into_owned();
        if path(&n).is_ok() && entry.file_type()?.is_file() {
            files.push(json!({"name":n,"size":entry.metadata()?.len(),"time":entry.metadata()?.modified()?.duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()}));
        }
    }
    files.sort_by_key(|v| -num(&v["time"]));
    Ok(json!(files))
}
pub async fn download(
    State(app): State<App>,
    Param(name): Param<String>,
    req: Request,
) -> Result<Response> {
    api::auth(&app, req.headers(), &db()?)?.require_admin()?;
    let p = path(&name)?;
    if !p.symlink_metadata()?.is_file() {
        return Err(denied());
    }
    let mut res = ServeFile::new(p)
        .oneshot(req)
        .await
        .unwrap()
        .into_response();
    res.headers_mut()
        .insert("cache-control", "no-store".parse().unwrap());
    res.headers_mut().insert(
        "content-disposition",
        format!("attachment; filename={name}").parse().unwrap(),
    );
    Ok(res)
}
fn import(c: &Connection, v: &V, replace: bool) -> Result<()> {
    if v["format"] != "VPlayw-1" {
        return Err(bad("配置版本不兼容"));
    }
    let settings: Settings =
        serde_json::from_value(v["settings"].clone()).map_err(|_| bad("设置格式错误"))?;
    settings.validate()?;
    for k in ["lists", "libs", "progress"] {
        if !v[k].is_array() {
            return Err(bad("配置不完整"));
        }
    }
    if replace {
        c.execute_batch("DELETE FROM lists;DELETE FROM progress")?;
    }
    let mut keep = vec![];
    for l in v["libs"].as_array().unwrap() {
        let roots: Vec<String> =
            serde_json::from_value(l["roots"].clone()).map_err(|_| bad("媒体库路径错误"))?;
        if roots.is_empty()
            || strval(&l["name"]).is_empty()
            || num(&l["id"]) <= 0
            || !matches!(strval(&l["kind"]), "movie" | "tv" | "photo" | "music")
        {
            return Err(bad("媒体库格式错误"));
        }
        for p in &roots {
            scan::root(Path::new(p))?;
        }
        keep.push(num(&l["id"]));
        c.execute("INSERT INTO libs VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,kind=excluded.kind,roots=excluded.roots",params![l["id"],strval(&l["name"]),strval(&l["kind"]),l["roots"].to_string()])?;
    }
    if replace {
        c.execute(
            "DELETE FROM libs WHERE id NOT IN (select value from json_each(?))",
            [json!(keep).to_string()],
        )?;
    }
    for l in v["lists"].as_array().unwrap() {
        if !l["items"]
            .as_array()
            .is_some_and(|ids| ids.iter().all(|x| num(x) > 0))
            || num(&l["id"]) <= 0
            || num(&l["user"]) <= 0
            || strval(&l["name"]).is_empty()
            || !matches!(strval(&l["kind"]), "collection" | "playlist")
        {
            return Err(bad("列表格式错误"));
        }
        c.execute(
            "INSERT OR REPLACE INTO lists VALUES(?,?,?,?,?)",
            params![
                l["id"],
                l["user"],
                strval(&l["name"]),
                strval(&l["kind"]),
                l["items"].to_string()
            ],
        )?;
    }
    for p in v["progress"].as_array().unwrap() {
        if num(&p["media"]) <= 0
            || num(&p["user"]) <= 0
            || !p["pos"].as_f64().is_some_and(|pos| pos >= 0.)
            || !matches!(p["watched"].as_i64(), Some(0 | 1))
            || !p["updated"].is_i64()
        {
            return Err(bad("进度格式错误"));
        }
        c.execute(
            "INSERT OR REPLACE INTO progress VALUES(?,?,?,?,?)",
            params![p["user"], p["media"], p["pos"], p["watched"], p["updated"]],
        )?;
    }
    c.execute(
        "REPLACE INTO settings VALUES('options',?),('interval',?)",
        params![json!(settings).to_string(), settings.interval],
    )?;
    Ok(())
}
fn validate(c: &Connection, schema: &str) -> Result<()> {
    let check: String = c.query_row(&format!("PRAGMA {schema}.integrity_check"), [], |r| {
        r.get(0)
    })?;
    if check != "ok"
        || c.prepare(&format!("PRAGMA {schema}.foreign_key_check"))?
            .exists([])?
    {
        return Err(bad("数据库完整性校验未通过"));
    }
    for table in TABLES {
        if !c.query_row(&format!("SELECT EXISTS(SELECT 1 FROM {schema}.sqlite_master s JOIN main.sqlite_master m ON s.name=m.name AND s.sql=m.sql WHERE s.type='table' AND s.name=?)"),[table],|r|r.get::<_,bool>(0))?{return Err(bad("数据库表结构不兼容"))}
    }
    Ok(())
}
fn restore(app: &Server, h: HeaderMap, mode: String, body: Bytes) -> Result<V> {
    let _guard = ACCESS
        .try_write()
        .map_err(|_| bad("资料库正忙，请等待扫描或写入完成后重试"))?;
    let _lock = LOCK.lock().unwrap();
    let mut c = db()?;
    api::auth(app, &h, &c)?.require_admin()?;
    if !matches!(mode.as_str(), "replace" | "merge") {
        return Err(bad("恢复模式错误"));
    }
    fs::create_dir_all(DIR)?;
    let tmp = Temp(Path::new(DIR).join(uid()));
    let full = body.starts_with(b"SQLite format 3\0");
    let config = if full {
        if mode != "replace" {
            return Err(bad("完整备份只能覆盖恢复"));
        }
        fs::write(&tmp.0, &body)?;
        c.execute_batch("PRAGMA trusted_schema=OFF")?;
        c.execute(
            "ATTACH DATABASE ? AS incoming",
            [format!("file:{}?mode=ro&immutable=1", tmp.0.display())],
        )
        .map_err(|_| bad("数据库文件损坏"))?;
        validate(&c, "incoming").map_err(|_| bad("备份完整性或表结构校验失败"))?;
        V::Null
    } else {
        serde_json::from_slice(&body).map_err(|_| bad("文件损坏或格式错误"))?
    };
    let tx = c.transaction_with_behavior(TransactionBehavior::Immediate)?;
    validate(&tx, "main")?;
    let safety = create(&db()?, "before", true)?;
    if full {
        for table in TABLES.iter().rev() {
            tx.execute(&format!("DELETE FROM {table}"), [])?;
        }
        for table in TABLES {
            tx.execute(
                &format!("INSERT INTO {table} SELECT * FROM incoming.{table}"),
                [],
            )?;
        }
        Settings::read(&tx)?.validate()?;
        if !tx
            .prepare("SELECT 1 FROM users WHERE admin=1")?
            .exists([])?
        {
            return Err(bad("缺少管理员"));
        }
        tx.execute("REPLACE INTO settings VALUES('secret',?)", [&app.key])?;
        tx.execute_batch("DELETE FROM settings WHERE k GLOB 'epoch*'; INSERT INTO settings SELECT 'epoch'||id,hex(randomblob(16)) FROM users;")?;
        if tx
            .prepare("SELECT 1 FROM incoming.sqlite_master WHERE name='images' AND type='table'")?
            .exists([])?
        {
            let mut q = tx.prepare("SELECT name,body FROM incoming.images")?;
            let mut rows = q.query([])?;
            while let Some(r) = rows.next()? {
                let p = art_path(&r.get::<_, String>(0)?)?;
                let bytes: Vec<u8> = r.get(1)?;
                if !bytes.starts_with(&[255, 216, 255]) {
                    return Err(bad("图片损坏"));
                }
                if p.exists() {
                    if fs::read(p)? != bytes {
                        return Err(bad("图片内容冲突"));
                    }
                } else {
                    let file = Temp(Path::new("/config/art").join(uid()));
                    fs::write(&file.0, bytes)?;
                    fs::rename(&file.0, p)?;
                }
            }
        }
    } else {
        import(&tx, &config, mode == "replace")?;
    }
    validate(&tx, "main")?;
    tx.commit()?;
    app.sessions.lock().unwrap().clear();
    Ok(json!({"snapshot":safety,"full":full}))
}
pub async fn upload(
    State(app): State<App>,
    Param(mode): Param<String>,
    h: HeaderMap,
    req: Request,
) -> Result<Json<V>> {
    api::auth(&app, &h, &db()?)?.require_admin()?;
    let body = axum::body::to_bytes(req.into_body(), 512 * 1024 * 1024)
        .await
        .map_err(|_| bad("上传失败，文件上限为 512 MB"))?;
    Ok(Json(
        tokio::task::spawn_blocking(move || restore(&app, h, mode, body)).await??,
    ))
}
#[test]
fn names_and_exports() -> Result<()> {
    let c = Connection::open_in_memory()?;
    init(&c)?;
    c.execute_batch("INSERT INTO users(id,name,hash,admin) VALUES(1,'test','private-value',1);INSERT INTO lists VALUES(1,1,'test','playlist','[]')")?;
    let data = export(&c)?;
    assert!(!data.to_string().contains("private-value"));
    assert!(!data.to_string().contains(&setting(&c, "secret")?));
    import(&c, &data, true)?;
    assert_eq!(export(&c)?, data);
    let n = format!("before-1234567890-{}.db", uid());
    assert!(path(&n).is_ok());
    for invalid in [
        format!("../{n}"),
        format!("{n}/.."),
        "library.db".to_owned(),
    ] {
        assert!(path(&invalid).is_err());
    }
    assert!(art_path("../avatar.jpg").is_err());
    Ok(())
}
