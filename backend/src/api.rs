use super::*;
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use jsonwebtoken::{DecodingKey, EncodingKey, Header, Validation, decode, encode};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
struct Claims {
    sub: i64,
    exp: i64,
    #[serde(default)]
    epoch: String,
    #[serde(default)]
    iat: i64,
}
#[derive(Serialize)]
pub struct User {
    pub id: i64,
    pub name: String,
    pub admin: bool,
    pub age: i64,
    pub expires: i64,
    pub avatar: String,
}
impl User {
    pub fn require_admin(&self) -> Result<()> {
        if self.admin { Ok(()) } else { Err(denied()) }
    }
    pub fn allow(&self, m: &V) -> Result<()> {
        if self.admin || self.age >= num(&m["age"]) {
            Ok(())
        } else {
            Err(denied())
        }
    }
}
pub fn auth(app: &Server, h: &HeaderMap, c: &Connection) -> Result<User> {
    let token = h
        .get("cookie")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(';').find_map(|x| x.trim().strip_prefix("vp=")))
        .unwrap_or_default();
    let claims = decode::<Claims>(
        token,
        &DecodingKey::from_secret(app.key.as_bytes()),
        &Validation::default(),
    )
    .map_err(|_| Error(StatusCode::UNAUTHORIZED, "请重新登录".into()))?
    .claims;
    let id = claims.sub;
    if claims.epoch != setting(c, &format!("epoch{id}"))?
        || claims.iat > 0 && claims.iat + Settings::read(c)?.days * 86400 <= now()
    {
        return Err(Error(StatusCode::UNAUTHORIZED, "请重新登录".into()));
    }
    Ok(c.query_row(
        "SELECT id,name,admin,age,avatar FROM users WHERE id=?",
        [id],
        |r| {
            Ok(User {
                id: r.get(0)?,
                name: r.get(1)?,
                admin: r.get(2)?,
                age: r.get(3)?,
                expires: claims.exp,
                avatar: r.get(4)?,
            })
        },
    )?)
}
fn cookie(value: String, ttl: i64) -> Response {
    (
        [(
            "set-cookie",
            format!("vp={value}; Path=/; HttpOnly; SameSite=Strict; Max-Age={ttl}"),
        )],
        Json(json!({"ok":true})),
    )
        .into_response()
}
fn throttle(app: &Server, key: &str) -> Result<()> {
    let mut attempts = app.attempts.lock().unwrap();
    attempts.retain(|_, (t, _)| t.elapsed().as_secs() < 60);
    let entry = attempts.entry(key.into()).or_insert((Instant::now(), 0));
    if entry.1 >= 6 {
        return Err(Error(
            StatusCode::TOO_MANY_REQUESTS,
            "请一分钟后重试".into(),
        ));
    }
    entry.1 += 1;
    Ok(())
}
fn create(c: &Connection, v: &V, admin: bool) -> Result<i64> {
    let name = strval(&v["name"]);
    let pass = strval(&v["password"]);
    if name.is_empty()
        || name.len() > 80
        || pass.len() > 128
        || if admin {
            pass.len() < 8
        } else {
            pass.len() != 4 || !pass.bytes().all(|x| x.is_ascii_digit())
        }
    {
        return Err(bad(
            "请填写用户名及至少 8 位管理员密码，家庭成员使用 4 位数字 PIN",
        ));
    }
    let hash = password_hash(pass)?;
    let age = if admin {
        18
    } else {
        num(&v["age"]).clamp(0, 18)
    };
    if c.execute("INSERT OR IGNORE INTO users(name,hash,admin,age) SELECT ?,?,?,? WHERE NOT ? OR NOT EXISTS(SELECT 1 FROM users)",params![name,hash,admin,age,admin])?==0{return Err(bad("已初始化或用户名重复"))}
    Ok(c.last_insert_rowid())
}
fn login(app: &Server, c: &Connection, v: &V, setup: bool) -> Result<Response> {
    let name = strval(&v["name"]);
    let id = if setup {
        throttle(app, "")?;
        create(c, v, true)?
    } else {
        let invalid = || bad("用户名或密码错误");
        let (id, hash): (i64, String) = c
            .query_row("SELECT id,hash FROM users WHERE name=?", [name], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .optional()?
            .ok_or_else(invalid)?;
        throttle(app, name)?;
        Argon2::default()
            .verify_password(
                strval(&v["password"]).as_bytes(),
                &PasswordHash::new(&hash).map_err(|_| invalid())?,
            )
            .map_err(|_| invalid())?;
        app.attempts.lock().unwrap().remove(name);
        id
    };
    let ttl = Settings::read(c)?.days * 86400;
    let token = encode(
        &Header::default(),
        &Claims {
            sub: id,
            exp: now() + ttl,
            epoch: setting(c, &format!("epoch{id}"))?,
            iat: now(),
        },
        &EncodingKey::from_secret(app.key.as_bytes()),
    )
    .map_err(|_| denied())?;
    Ok(cookie(token, ttl))
}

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
    let (path,raw,roots):(String,String,String)=c.query_row("SELECT path,json_patch(data,edits),roots FROM media JOIN libs ON libs.id=lib WHERE media.id=?",[id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?.ok_or_else(||bad("媒体不存在"))?;
    let mut m: V = serde_json::from_str(&raw)?;
    if m["age"].is_null() {
        m["age"] = json!(Settings::read(c)?.default_age)
    }
    u.allow(&m)?;
    let file = scan::safe_file(
        Path::new(&path),
        &serde_json::from_str::<Vec<String>>(&roots)?,
    )?;
    Ok((file, m))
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
const SAVE_SERIES: &str = "REPLACE INTO progress(user,media,pos,watched,updated)
                 SELECT ?,id,0,?,? FROM media
                 WHERE lib=(SELECT lib FROM media WHERE id=?)
                   AND json_extract(json_patch(data,edits),'$.show')=?
                   AND (? OR json_extract(data,'$.season')=?)
                   AND coalesce(json_extract(json_patch(data,edits),'$.age'),?)<=?";
fn batch(
    c: &mut Connection,
    user: i64,
    age: i64,
    default_age: i64,
    v: &V,
    list: Option<i64>,
) -> Result<()> {
    let mut ids: Vec<i64> =
        serde_json::from_value(v["ids"].clone()).map_err(|_| bad("媒体编号格式错误"))?;
    let mut seen = std::collections::HashSet::new();
    ids.retain(|id| seen.insert(*id));
    if ids.is_empty() {
        return Err(bad("请选择媒体"));
    }
    let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let raw = json!(ids).to_string();
    let allowed:i64=tx.query_row("SELECT count(*) FROM media WHERE id IN (SELECT value FROM json_each(?)) AND coalesce(json_extract(json_patch(data,edits),'$.age'),?)<=?",params![raw,default_age,age],|r|r.get(0))?;
    if allowed != ids.len() as i64 {
        return Err(denied());
    }
    if let Some(id) = list {
        let existing: String = tx
            .query_row(
                "SELECT items FROM lists WHERE id=? AND user=?",
                params![id, user],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(denied)?;
        let mut all: Vec<i64> = serde_json::from_str(&existing)?;
        all.extend(ids);
        seen.clear();
        all.retain(|i| seen.insert(*i));
        tx.execute(
            "UPDATE lists SET items=? WHERE id=? AND user=?",
            params![json!(all).to_string(), id, user],
        )?;
    } else {
        let watched = v["watched"].as_bool().ok_or_else(|| bad("缺少观看状态"))?;
        tx.execute("REPLACE INTO progress(user,media,pos,watched,updated) SELECT ?,value,0,?,? FROM json_each(?)",params![user,watched,now(),raw])?;
    }
    tx.commit()?;
    Ok(())
}
pub fn handle(app: App, op: String, h: HeaderMap, v: V) -> Result<Response> {
    let _guard = backup::ACCESS.read().unwrap();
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
        "sync" => {
            out = json!({"scan":if u.admin{json!(*app.scan.lock().unwrap())}else{V::Null},"count":c.query_row("select count(*) from media",[],|r|r.get::<_,i64>(0))?});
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
            out = catalog(&c, &u, &app, op == "bootstrap")?;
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
            let pin = op == "pin";
            if !pin {
                u.require_admin()?
            } else if u.admin {
                return Err(denied());
            }
            let admin = op == "password";
            let target = if admin || pin { u.id } else { id };
            let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let hash: String = tx
                .query_row(
                    "SELECT hash FROM users WHERE id=? AND admin=?",
                    params![target, admin],
                    |r| r.get(0),
                )
                .optional()?
                .ok_or_else(denied)?;
            if op == "deleteMember" {
                tx.execute("DELETE FROM lists WHERE user=?", [target])?;
                tx.execute("DELETE FROM progress WHERE user=?", [target])?;
                tx.execute("DELETE FROM users WHERE id=?", [target])?;
            } else {
                let pass = strval(&v["password"]);
                if admin || pin {
                    throttle(&app, &u.name)?;
                    Argon2::default()
                        .verify_password(
                            strval(&v["current"]).as_bytes(),
                            &PasswordHash::new(&hash).map_err(|_| denied())?,
                        )
                        .map_err(|_| bad("当前密码不正确"))?;
                    if pin && (pass.len() != 4 || !pass.bytes().all(|x| x.is_ascii_digit())) {
                        return Err(bad("PIN 需要四位数字"));
                    }
                    if admin && (pass.len() < 8 || pass.len() > 128) {
                        return Err(bad("新密码需 8–128 字节"));
                    }
                } else {
                    if !pass.is_empty()
                        && (pass.len() != 4 || !pass.bytes().all(|x| x.is_ascii_digit()))
                    {
                        return Err(bad("PIN 需要四位数字"));
                    }
                    if let Some(age) = v["age"].as_i64() {
                        tx.execute(
                            "UPDATE users SET age=? WHERE id=?",
                            params![age.clamp(0, 18), target],
                        )?;
                    }
                }
                if !pass.is_empty() {
                    tx.execute(
                        "UPDATE users SET hash=? WHERE id=?",
                        params![password_hash(pass)?, target],
                    )?;
                }
            }
            tx.execute(
                "REPLACE INTO settings VALUES(?,?)",
                params![format!("epoch{target}"), uid()],
            )?;
            tx.commit()?;
            app.sessions.lock().unwrap().retain(|_, s| s.user != target);
            if admin || pin {
                app.attempts.lock().unwrap().remove(&u.name);
                return login(
                    &app,
                    &c,
                    &json!({"name":u.name,"password":v["password"]}),
                    false,
                );
            }
        }
        "season" | "series" => {
            let (_, m) = media(&c, &u, id)?;
            if m["kind"] != "tv" {
                return Err(bad("仅适用于剧集"));
            }
            c.execute(
                SAVE_SERIES,
                params![
                    u.id,
                    v["watched"] == true,
                    now(),
                    id,
                    strval(&m["show"]),
                    op == "series",
                    num(&m["season"]),
                    Settings::read(&c)?.default_age,
                    u.age
                ],
            )?;
        }
        "refresh" | "rebuild" | "settings" | "library" | "scan" | "removeLibrary" => {
            u.require_admin()?;
            if op == "settings" {
                Settings::update(&mut c, &v)?;
            }
            if op == "refresh" {
                let (path, _) = media(&c, &u, id)?;
                scan::refresh(&c, id, &path)?;
                return Ok(Json(out).into_response());
            }
            if op == "rebuild" {
                c.execute("REPLACE INTO settings VALUES('revision',?)", [uid()])?;
            }
            let target = match op.as_str() {
                "library" => library(&mut c, &v)?,
                "scan" => id,
                _ => 0,
            };
            if op == "removeLibrary" {
                c.execute("DELETE FROM libs WHERE id=?", [id])?;
            }
            app.trigger
                .try_send(target)
                .map_err(|_| bad("扫描队列已满"))?;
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
            out = crate::metadata::diagnostics(&c)?;
            trickplay::probe(&mut out);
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
        "list" | "progress" if v.get("ids").is_some() => {
            let age = Settings::read(&c)?.default_age as i64;
            batch(&mut c, u.id, u.age, age, &v, (op == "list").then_some(id))?;
        }
        "list" => {
            let name = strval(&v["name"]);
            let kind = strval(&v["kind"]);
            if name.is_empty() || !matches!(kind, "collection" | "playlist") {
                return Err(bad("请输入列表名称"));
            }
            let ids: Vec<i64> =
                serde_json::from_value(v["items"].clone()).map_err(|_| bad("列表格式错误"))?;
            let items = json!(ids).to_string();
            let allowed:i64=c.query_row("SELECT count(*) FROM json_each(?) j JOIN browse b ON b.id=j.value WHERE coalesce(b.age,?)<=?",params![items,Settings::read(&c)?.default_age,u.age],|r|r.get(0))?;
            if allowed != ids.len() as i64 {
                return Err(denied());
            }
            if id == 0 {
                c.execute(
                    "INSERT INTO lists(user,name,kind,items) VALUES(?,?,?,?)",
                    params![u.id, name, kind, items],
                )?;
            } else {
                c.execute(
                    "UPDATE lists SET name=?,items=? WHERE user=? AND id=?",
                    params![name, items, u.id, id],
                )?;
            }
        }
        "removeList" => {
            c.execute("DELETE FROM lists WHERE user=? AND id=?", params![u.id, id])?;
        }
        "progress" => {
            let (_, m) = media(&c, &u, id)?;
            let duration = m["duration"].as_f64().unwrap_or_default();
            let pos = v["pos"]
                .as_f64()
                .unwrap_or_default()
                .clamp(0., duration.max(0.));
            let watched = v["watched"]
                .as_bool()
                .unwrap_or(duration > 0. && pos >= duration * 0.95);
            c.execute(
                "REPLACE INTO progress VALUES(?,?,?,?,?)",
                params![u.id, id, if watched { 0. } else { pos }, watched, now()],
            )?;
        }
        "start" => out = play::open(&app, &c, &u, &v, &h)?,
        "beat" | "stop" | "activity" => out = play::control(&app, &u, &op, &v)?,
        _ => return Err(bad("未知操作")),
    }
    Ok(Json(out).into_response())
}
fn password_hash(pass: &str) -> Result<String> {
    let salt = SaltString::encode_b64(Uuid::new_v4().as_bytes()).unwrap();
    let hash = Argon2::default()
        .hash_password(pass.as_bytes(), &salt)
        .map_err(|_| bad("密码无效"))?
        .to_string();
    Ok(hash)
}

#[test]
fn batch_progress() -> Result<()> {
    let mut c = Connection::open_in_memory()?;
    c.execute_batch(r#"CREATE TABLE media(id INTEGER,lib INTEGER,data TEXT,edits TEXT DEFAULT '{}');
CREATE TABLE progress(user INTEGER,media INTEGER,pos REAL,watched INTEGER,updated INTEGER,PRIMARY KEY(user,media));
INSERT INTO media(id,lib,data) VALUES(1,1,'{"show":"A","season":1}'),(2,1,'{"show":"A","season":2}'),(3,2,'{"show":"A"}'),(4,1,'{"show":"B"}'),(5,1,'{"show":"A","age":18}');"#)?;
    for watched in [true, false] {
        batch(
            &mut c,
            7,
            12,
            0,
            &json!({"ids":[1,2,1],"watched":watched}),
            None,
        )?;
        assert_eq!(
            c.query_row(
                "SELECT count(*) FROM progress WHERE user=7 AND watched=? AND pos=0",
                [watched],
                |r| r.get::<_, i64>(0)
            )?,
            2
        );
    }
    assert!(batch(&mut c, 7, 12, 0, &json!({"ids":[1,5],"watched":true}), None).is_err());
    assert_eq!(
        c.query_row("SELECT sum(watched) FROM progress", [], |r| r
            .get::<_, i64>(0))?,
        0
    );
    Ok(())
}
#[test]
fn whole_series_progress() -> Result<()> {
    let c = Connection::open_in_memory()?;
    c.execute_batch(r#"CREATE TABLE media(id INTEGER,lib INTEGER,data TEXT,edits TEXT DEFAULT '{}');
CREATE TABLE progress(user INTEGER,media INTEGER,pos REAL,watched INTEGER,updated INTEGER,PRIMARY KEY(user,media));
INSERT INTO media(id,lib,data) VALUES(1,1,'{"show":"A","season":1}'),(2,1,'{"show":"A","season":2}'),(3,2,'{"show":"A"}'),(4,1,'{"show":"B"}'),(5,1,'{"show":"A","age":18}');"#)?;
    for watched in [true, false] {
        assert_eq!(
            c.execute(
                SAVE_SERIES,
                params![7, watched, 100, 1, "A", true, 1, 0, 12]
            )?,
            2
        );
        let count: i64 = c.query_row(
            "SELECT count(*) FROM progress WHERE user=7 AND watched=? AND pos=0",
            [watched],
            |r| r.get(0),
        )?;
        assert_eq!(count, 2);
    }
    Ok(())
}
