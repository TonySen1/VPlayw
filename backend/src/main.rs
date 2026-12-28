mod backup;
mod browse;
mod chapters;
mod metadata;
mod settings;
mod trickplay;
use settings::Settings;
mod api;
mod play;
mod scan;

use axum::{
    Json, Router,
    body::Body,
    extract::{Path as Param, Request, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value as V, json};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tower_http::services::{ServeDir, ServeFile};
use uuid::Uuid;

type App = Arc<Server>;
type Result<T> = std::result::Result<T, Error>;
#[derive(Debug)]
struct Error(StatusCode, String);
impl IntoResponse for Error {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"error":self.1}))).into_response()
    }
}
macro_rules! internal {($($t:ty),*)=>{$(impl From<$t> for Error{
 fn from(e:$t)->Self{eprintln!("{e}");Error(StatusCode::INTERNAL_SERVER_ERROR,"操作失败，请查看服务器日志".into())}
})*}}
internal!(
    std::io::Error,
    rusqlite::Error,
    serde_json::Error,
    tokio::task::JoinError
);
fn bad(s: &str) -> Error {
    Error(StatusCode::BAD_REQUEST, s.into())
}
fn denied() -> Error {
    Error(StatusCode::FORBIDDEN, "无访问权限".into())
}
fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}
fn uid() -> String {
    Uuid::new_v4().simple().to_string()
}
fn strval(v: &V) -> &str {
    v.as_str().unwrap_or_default().trim()
}
fn num(v: &V) -> i64 {
    v.as_i64().unwrap_or_default()
}
fn db() -> Result<Connection> {
    let c = Connection::open("/config/library.db")?;
    c.busy_timeout(Duration::from_secs(5))?;
    c.execute_batch("PRAGMA foreign_keys=ON;")?;
    Ok(c)
}
fn init(c: &Connection) -> Result<()> {
    c.execute_batch("PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY,v TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,name TEXT UNIQUE,hash TEXT,admin INTEGER,age INTEGER);
 CREATE TABLE IF NOT EXISTS libs(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT,kind TEXT,roots TEXT);
 CREATE TABLE IF NOT EXISTS media(id INTEGER PRIMARY KEY AUTOINCREMENT,lib INTEGER REFERENCES libs ON DELETE CASCADE,path TEXT,stamp TEXT,data TEXT,edits TEXT DEFAULT '{}',UNIQUE(lib,path));
 CREATE TABLE IF NOT EXISTS progress(user INTEGER REFERENCES users,media INTEGER REFERENCES media ON DELETE CASCADE,pos REAL,watched INTEGER,updated INTEGER,PRIMARY KEY(user,media));
 CREATE TABLE IF NOT EXISTS lists(id INTEGER PRIMARY KEY AUTOINCREMENT,user INTEGER REFERENCES users,name TEXT,kind TEXT,items TEXT);")?;
    if !c.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('users') WHERE name='avatar')",
        [],
        |r| r.get::<_, bool>(0),
    )? {
        c.execute_batch("ALTER TABLE users ADD COLUMN avatar TEXT NOT NULL DEFAULT ''")?;
    }
    c.execute(
        "INSERT OR IGNORE INTO settings VALUES('secret',?)",
        [format!("{}{}", uid(), uid())],
    )?;
    Ok(())
}
fn setting(c: &Connection, k: &str) -> Result<String> {
    Ok(
        c.query_row("SELECT v FROM settings WHERE k=?", [k], |r| r.get(0))
            .optional()?
            .unwrap_or_default(),
    )
}
struct Server {
    key: String,
    sessions: Mutex<HashMap<String, play::Session>>,
    attempts: Mutex<HashMap<String, (Instant, u32)>>,
    scan: Mutex<scan::Status>,
    trigger: std::sync::mpsc::SyncSender<i64>,
}
async fn health() -> Json<V> {
    Json(json!({"ok":true}))
}
async fn status(State(app): State<App>, h: HeaderMap) -> Result<Json<V>> {
    let c = db()?;
    let setup: bool = c.query_row("SELECT NOT EXISTS(SELECT 1 FROM users)", [], |r| r.get(0))?;
    let authenticated = !setup && api::auth(&app, &h, &c).is_ok();
    Ok(Json(json!({"setup":setup,"authenticated":authenticated})))
}
async fn action(
    State(app): State<App>,
    Param(op): Param<String>,
    h: HeaderMap,
    Json(v): Json<V>,
) -> Result<Response> {
    tokio::task::spawn_blocking(move || api::handle(app, op, h, v)).await?
}
#[tokio::main]
async fn main() -> Result<()> {
    fs::create_dir_all("/config/art")?;
    let tmp = Path::new("/transcode/vplayw");
    if tmp.exists() {
        for entry in fs::read_dir(tmp)?.flatten() {
            let name = entry.file_name();
            let n = name.to_string_lossy();
            if n.len() == 32
                && n.bytes().all(|x| x.is_ascii_hexdigit())
                && entry.file_type()?.is_dir()
            {
                fs::remove_dir_all(entry.path())?;
            }
        }
    }
    fs::create_dir_all(tmp)?;
    let c = db()?;
    init(&c)?;
    browse::init(&c)?;
    let (trigger, rx) = std::sync::mpsc::sync_channel(16);
    let app = Arc::new(Server {
        key: setting(&c, "secret")?,
        sessions: Mutex::default(),
        attempts: Mutex::default(),
        scan: Mutex::default(),
        trigger,
    });
    drop(c);
    scan::start(app.clone(), rx);
    play::reaper(app.clone());
    let router = Router::new()
        .route("/api/health", get(health))
        .route("/api/status", get(status))
        .route(
            "/api/{op}",
            post(action).layer(axum::extract::DefaultBodyLimit::max(29 * 1024 * 1024)),
        )
        .route(
            "/backup/{name}",
            get(backup::download)
                .post(backup::upload)
                .layer(axum::extract::DefaultBodyLimit::max(512 * 1024 * 1024)),
        )
        .route("/preview/{id}/{key}", get(trickplay::image))
        .route("/chapter/{id}/{index}", get(chapters::image))
        .route("/asset/avatar/{user_id}", get(play::avatar))
        .route("/asset/{id}/local/{idx}", get(play::local))
        .route("/asset/{id}/{name}", get(play::asset))
        .route("/stream/{sid}/{name}", get(play::stream))
        .fallback_service(ServeDir::new("dist"))
        .with_state(app.clone());
    let listener = tokio::net::TcpListener::bind("0.0.0.0:8096").await?;
    axum::serve(listener, router)
        .with_graceful_shutdown(async move {
            #[cfg(unix)]
            {
                let mut term =
                    tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
                        .unwrap();
                tokio::select! {_=term.recv()=>(),_=tokio::signal::ctrl_c()=>()}
            }
            #[cfg(not(unix))]
            let _ = tokio::signal::ctrl_c().await;
            app.sessions.lock().unwrap().clear();
        })
        .await?;
    Ok(())
}
