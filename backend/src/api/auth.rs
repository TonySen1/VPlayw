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
pub(super) fn cookie(value: String, ttl: i64) -> Response {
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
pub(super) fn create(c: &Connection, v: &V, admin: bool) -> Result<i64> {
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
pub(super) fn login(app: &Server, c: &Connection, v: &V, setup: bool) -> Result<Response> {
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

fn password_hash(pass: &str) -> Result<String> {
    let salt = SaltString::encode_b64(Uuid::new_v4().as_bytes()).unwrap();
    let hash = Argon2::default()
        .hash_password(pass.as_bytes(), &salt)
        .map_err(|_| bad("密码无效"))?
        .to_string();
    Ok(hash)
}

pub(super) fn update_member(
    app: &Server,
    c: &mut Connection,
    u: &User,
    op: &str,
    v: &V,
) -> Result<Response> {
    let id = num(&v["id"]);
    let pin = op == "pin";
    if !pin {
        u.require_admin()?
    } else if u.admin {
        return Err(denied());
    }
    let admin = op == "password";
    let target = if admin || pin { u.id } else { id };
    let hash: String = c
        .query_row(
            "SELECT hash FROM users WHERE id=? AND admin=?",
            params![target, admin],
            |r| r.get(0),
        )
        .optional()?
        .ok_or_else(denied)?;
    let pass = strval(&v["password"]);
    if op != "deleteMember" {
        if admin || pin {
            throttle(app, &u.name)?;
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
            if !pass.is_empty() && (pass.len() != 4 || !pass.bytes().all(|x| x.is_ascii_digit())) {
                return Err(bad("PIN 需要四位数字"));
            }
        }
    }
    let new_hash = if op != "deleteMember" && !pass.is_empty() {
        Some(password_hash(pass)?)
    } else {
        None
    };
    let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    if !tx
        .prepare("SELECT 1 FROM users WHERE id=? AND admin=? AND hash=?")?
        .exists(params![target, admin, hash])?
    {
        return Err(bad("用户资料已更改，请重试"));
    }
    if op == "deleteMember" {
        tx.execute("DELETE FROM lists WHERE user=?", [target])?;
        tx.execute("DELETE FROM progress WHERE user=?", [target])?;
        tx.execute("DELETE FROM users WHERE id=?", [target])?;
    } else {
        if op == "member"
            && let Some(age) = v["age"].as_i64()
        {
            tx.execute(
                "UPDATE users SET age=? WHERE id=?",
                params![age.clamp(0, 18), target],
            )?;
        }
        if let Some(hash) = new_hash {
            tx.execute("UPDATE users SET hash=? WHERE id=?", params![hash, target])?;
        }
    }
    tx.execute(
        "REPLACE INTO settings VALUES(?,?)",
        params![format!("epoch{target}"), uid()],
    )?;
    tx.commit()?;
    play::clear(app, Some(target));
    if admin || pin {
        app.attempts.lock().unwrap().remove(&u.name);
        return login(
            app,
            c,
            &json!({"name":u.name,"password":v["password"]}),
            false,
        );
    }

    Ok(Json(json!({"ok":true})).into_response())
}
