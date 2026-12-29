use super::*;

mod auth;
mod library;
mod progress;
pub use auth::{User, auth};
use auth::{cookie, create, login};

pub fn libraries(c: &Connection) -> Result<Vec<V>> {
    let mut q = c.prepare(
        "SELECT json_object('id',id,'name',name,'kind',kind,'roots',json(roots)) FROM libs",
    )?;
    rows(&mut q, [])
}
pub fn rows<P: rusqlite::Params>(q: &mut rusqlite::Statement, p: P) -> Result<Vec<V>> {
    q.query_map(p, |r| r.get::<_, String>(0))?
        .map(|s| Ok(serde_json::from_str(&s?)?))
        .collect()
}
pub fn media(c: &Connection, u: &User, id: i64) -> Result<(PathBuf, V)> {
    let (path, m, roots) = record(c, u, id)?;
    let file = scan::safe_file(
        Path::new(&path),
        &serde_json::from_str::<Vec<String>>(&roots)?,
    )?;
    Ok((file, m))
}
pub fn record(c: &Connection, u: &User, id: i64) -> Result<(String, V, String)> {
    let (path,raw,roots):(String,String,String)=c.query_row("SELECT path,json_patch(data,edits),roots FROM media JOIN libs ON libs.id=lib WHERE media.id=?",[id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?.ok_or_else(||bad("媒体不存在"))?;
    let mut m: V = serde_json::from_str(&raw)?;
    if m["age"].is_null() {
        m["age"] = json!(Settings::read(c)?.default_age)
    }
    u.allow(&m)?;
    Ok((path, m, roots))
}
fn catalog(c: &Connection, u: &User, app: &Server, light: bool) -> Result<V> {
    let mut libs = libraries(c)?;
    if !u.admin {
        for l in &mut libs {
            l["roots"] = V::Null
        }
    }
    let users = rows(
        &mut c.prepare(
            "SELECT json_object('id',id,'name',name,'admin',admin,'age',age,'avatar',avatar) FROM users",
        )?,
        [],
    )?;
    let items = if light {
        browse::home(c, u, 0)?
    } else {
        rows(&mut c.prepare("SELECT json_set(json_patch(data,edits),'$.age',coalesce(json_extract(json_patch(data,edits),'$.age'),?4),'$.path',CASE WHEN ?3 THEN path END,'$.id',id,'$.lib',lib,'$.pos',coalesce(pos,0),'$.watched',coalesce(watched,0),'$.updated',coalesce(updated,0)) FROM media LEFT JOIN progress ON media.id=progress.media AND user=?1 WHERE coalesce(json_extract(json_patch(data,edits),'$.age'),?4)<=?2 ORDER BY id DESC")?,params![u.id,u.age,u.admin,Settings::read(c)?.default_age])?
    };
    let lists=rows(&mut c.prepare("SELECT json_object('id',id,'kind',kind,'name',name,'items',json(items)) FROM lists WHERE user=?")?,[u.id])?;
    let scan = if u.admin {
        json!(*app.scan.lock().unwrap())
    } else {
        V::Null
    };
    Ok(
        json!({"settings":Settings::read(c)?,"user":u,"users":users,"libs":libs,"items":items,"lists":lists,"scan":scan,"tmdb":!setting(c,"tmdb")?.is_empty(),"interval":setting(c,"interval")?}),
    )
}
pub fn handle(app: App, op: String, h: HeaderMap, v: V) -> Result<Response> {
    let _guard = backup::ACCESS.try_read().map_err(|_| {
        Error(
            StatusCode::SERVICE_UNAVAILABLE,
            "正在恢复，请稍后重试".into(),
        )
    })?;
    let mut c = db()?;
    match op.as_str() {
        "setup" | "login" => return login(&app, &c, &v, op == "setup"),
        "logout" => return Ok(cookie(String::new(), 0)),
        _ => (),
    }
    let u = auth(&app, &h, &c)?;
    let id = num(&v["id"]);
    let mut out = json!({"ok":true});
    match op.as_str() {
        "plexSettings" => {
            u.require_admin()?;
            out = settings::plex_settings(&mut c, &v)?;
        }
        "sync" => {
            out = json!({"catalogRevision":c.query_row("SELECT revision FROM catalog_state WHERE id=1",[],|r|r.get::<_,i64>(0))?,"scan":if u.admin{json!(*app.scan.lock().unwrap())}else{V::Null},"count":c.query_row("select count(*) from media",[],|r|r.get::<_,i64>(0))?});
        }
        "items" | "search" => {
            let tx = c.transaction()?;
            out = browse::page(&tx, &u, &v)?;
        }
        "item" => {
            let mut items = browse::fetch(&c, &u, &json!([id]))?;
            let x = items.first().ok_or_else(denied)?;
            if x["kind"] == "tv" && !strval(&x["show"]).is_empty() {
                let ids = browse::page(
                    &c,
                    &u,
                    &json!({"lib":x["lib"],"kind":"tv","show":x["show"],"idsOnly":true}),
                )?;
                items = browse::fetch(&c, &u, &ids["ids"])?;
            }
            out = json!({"items":items});
        }
        "recommend" => out = json!({"items":browse::home(&c,&u,num(&v["lib"]))?}),
        "selected" => out = json!({"items":browse::fetch(&c,&u,&v["ids"])?}),
        "catalog" | "bootstrap" => {
            let revision: i64 =
                c.query_row("SELECT revision FROM catalog_state WHERE id=1", [], |r| {
                    r.get(0)
                })?;
            out = catalog(&c, &u, &app, op == "bootstrap")?;
            out["catalogRevision"] = json!(revision);
            if op == "bootstrap" {
                let age = Settings::read(&c)?.default_age;
                let recent=rows(&mut c.prepare("SELECT cast(id as text) FROM progress JOIN browse ON media=id WHERE user=? AND updated>0 AND coalesce(age,?)<=? ORDER BY updated DESC LIMIT 20")?,params![u.id,age,u.age])?;
                out["recent"] = json!(browse::fetch(&c, &u, &json!(recent))?);
                out["totals"]=c.query_row("SELECT count(*) FILTER(WHERE kind='movie' AND watched),count(*) FILTER(WHERE kind='tv' AND watched),count(*) FILTER(WHERE pos>0 AND NOT watched) FROM progress JOIN browse ON media=id WHERE user=? AND coalesce(age,?)<=?",params![u.id,age,u.age],|r|Ok(json!([r.get::<_,i64>(0)?,r.get::<_,i64>(1)?,r.get::<_,i64>(2)?,out["lists"].as_array().map_or(0,Vec::len)])))?;
            }
            out["version"] = json!(env!("CARGO_PKG_VERSION"));
            out["expires"] = json!(u.expires);
        }
        "user" => {
            u.require_admin()?;
            create(&c, &v, false)?;
        }
        "member" | "deleteMember" | "password" | "pin" => {
            return auth::update_member(&app, &mut c, &u, &op, &v);
        }
        "refresh" | "rebuild" | "settings" | "library" | "scan" | "removeLibrary" => {
            library::manage(&app, &mut c, &u, &op, &v)?;
        }
        "edit" | "artwork" => {
            u.require_admin()?;
            let (path, _) = media(&c, &u, id)?;
            crate::metadata::edit(&mut c, id, &path, &v, op == "artwork")?;
        }
        "avatar" => {
            crate::metadata::avatar(&mut c, &u, &v)?;
        }
        "artworkCandidates" => {
            u.require_admin()?;
            let (path, _) = media(&c, &u, id)?;
            out=json!(scan::candidates(&c,id,&path)?.iter().enumerate().map(|(idx,x)|json!({"idx":idx,"name":x.file.file_name().unwrap().to_string_lossy(),"kind":x.kind,"url":format!("/asset/{id}/local/{idx}")})).collect::<Vec<_>>());
        }
        "extractFrame" => {
            u.require_admin()?;
            let (path, m) = media(&c, &u, id)?;
            if !matches!(strval(&m["kind"]), "tv" | "movie") {
                return Err(bad("仅支持视频条目抽帧"));
            }
            let duration = m["duration"].as_f64().unwrap_or(0.0);
            drop(c);
            out = crate::metadata::extract_frame(&path, duration, &v)?;
        }
        "chapters" => {
            let (file, m) = media(&c, &u, id)?;
            let key = trickplay::key(&c, id)?;
            drop(c);
            out = chapters::list(&file, &m, &key)?.list;
        }
        "trickplay" => out = trickplay::request(&c, &u, id)?,
        "previewStats" => {
            u.require_admin()?;
            out = trickplay::stats()?;
        }
        "backups" => {
            u.require_admin()?;
            out = backup::manage(&c, &v)?;
        }
        "diagnostics" => {
            u.require_admin()?;
            out = crate::metadata::diagnostics(&c, v["refresh"] == true)?;
        }
        "rename" => {
            let name = strval(&v["name"]);
            if name.is_empty() || name.len() > 80 {
                return Err(bad("用户名无效"));
            }
            if c.execute(
                "UPDATE OR IGNORE users SET name=? WHERE id=?",
                params![name, u.id],
            )? == 0
            {
                return Err(bad("用户名已存在"));
            }
        }

        "list" | "removeList" | "progress" | "season" | "series" => {
            progress::update(&mut c, &u, &op, &v)?
        }
        "start" => out = play::open(&app, &c, &u, &v, &h)?,
        "beat" | "stop" | "activity" => out = play::control(&app, &u, &op, &v)?,
        _ => return Err(bad("未知操作")),
    }
    Ok(Json(out).into_response())
}
