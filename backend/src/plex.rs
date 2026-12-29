use super::*;
use axum::extract::{OriginalUri, Query};
use settings::PlexSettings;
use subtle::ConstantTimeEq;

const TOKEN: &str = "X-Plex-Token";

type OpenDb = fn() -> Result<Connection>;

pub fn routes(open: OpenDb) -> Router<App> {
    Router::new()
        .route("/status/sessions", get(stats))
        .route("/library/sections", get(stats))
        .route("/library/sections/{key}/all", get(stats))
        .route("/library/sections/{key}/albums", get(stats))
        .layer(axum::Extension(open))
}

async fn stats(
    State(app): State<App>,
    OriginalUri(uri): OriginalUri,
    axum::Extension(open): axum::Extension<OpenDb>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Result<impl IntoResponse> {
    let xml = tokio::task::spawn_blocking(move || {
        let _guard = backup::ACCESS
            .try_read()
            .map_err(|_| Error(StatusCode::SERVICE_UNAVAILABLE, "正在恢复".into()))?;
        let mut c = open()?;
        let tx = c.transaction()?;
        let token = headers
            .get(TOKEN)
            .and_then(|v| v.to_str().ok())
            .or_else(|| query.get(TOKEN).map(String::as_str))
            .unwrap_or_default();
        render(&tx, uri.path(), token, || {
            app.sessions.lock().unwrap().len()
        })
    })
    .await??;
    Ok(([("content-type", "application/xml; charset=utf-8")], xml))
}

fn render(
    c: &Connection,
    path: &str,
    token: &str,
    streams: impl FnOnce() -> usize,
) -> Result<String> {
    let config = PlexSettings::read(c)?;
    if !config.enabled
        || config.token.is_empty()
        || !bool::from(config.token.as_bytes().ct_eq(token.as_bytes()))
    {
        return Err(Error(StatusCode::UNAUTHORIZED, "未授权".into()));
    }
    match path {
        "/status/sessions" => Ok(format!(r#"<MediaContainer size="{}"/>"#, streams())),
        "/library/sections" => sections(c, config.include_video),
        _ => {
            let missing = || Error(StatusCode::NOT_FOUND, "媒体库不存在".into());
            let (key, endpoint) = path
                .trim_start_matches("/library/sections/")
                .split_once('/')
                .ok_or_else(missing)?;
            let id = key.parse::<i64>().map_err(|_| missing())?;
            let kind: String = c
                .query_row("SELECT kind FROM libs WHERE id=?", [id], |r| r.get(0))
                .optional()?
                .ok_or_else(missing)?;
            let sql = match (endpoint, kind.as_str()) {
                ("albums", "music") => {
                    "SELECT count(DISTINCT nullif(trim(album),'')) FROM browse WHERE lib=?"
                }
                ("albums", _) => return Ok(count_xml(0)),
                ("all", "tv") => {
                    "SELECT count(DISTINCT nullif(trim(series),'')) FROM browse WHERE lib=?"
                }
                _ => "SELECT count(*) FROM browse WHERE lib=?",
            };
            Ok(count_xml(c.query_row(sql, [id], |r| r.get(0))?))
        }
    }
}

fn count_xml(n: i64) -> String {
    format!(r#"<MediaContainer size="{n}" totalSize="{n}"/>"#)
}

fn sections(c: &Connection, include_video: bool) -> Result<String> {
    let mut stmt = c.prepare("SELECT id,kind,name FROM libs ORDER BY id")?;
    let mut rows = stmt.query([])?;
    let mut entries = String::new();
    let mut size = 0;
    while let Some(row) = rows.next()? {
        let id: i64 = row.get(0)?;
        let kind = match row.get::<_, String>(1)?.as_str() {
            "tv" => "show",
            "movie" => "movie",
            "music" => "artist",
            "photo" => "photo",
            "video" if include_video => "movie",
            _ => "video",
        };
        let mut title: String = row.get(2)?;
        title.retain(|ch| {
            matches!(ch, '\t' | '\n' | '\r')
                || (ch >= ' ' && !matches!(ch, '\u{fffe}' | '\u{ffff}'))
        });
        let title = title
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('"', "&quot;")
            .replace('\'', "&apos;");
        entries.push_str(&format!(
            r#"<Directory key="{id}" type="{kind}" title="{title}"/>"#
        ));
        size += 1;
    }
    // Homepage calls [].concat(Directory).filter(l => l._attributes.type ...).
    // A missing Directory produces [undefined]. A video is ignored by its filter.
    if size == 0 {
        entries.push_str(r#"<Directory key="0" type="video" title=""/>"#);
    }
    Ok(format!(
        r#"<MediaContainer size="{size}">{entries}</MediaContainer>"#
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use settings::plex_settings;

    #[tokio::test]
    async fn http_token_scope() -> Result<()> {
        use tower::ServiceExt;
        fn fixture() -> Result<Connection> {
            let c = Connection::open_in_memory()?;
            init(&c)?;
            c.execute(
                "INSERT INTO settings VALUES('plex',?)",
                [json!({"enabled":true,"token":"fixture"}).to_string()],
            )?;
            Ok(c)
        }
        let app = Arc::new(Server {
            key: uid(),
            sessions: Mutex::default(),
            attempts: Mutex::default(),
            scan: Mutex::default(),
            trigger: Default::default(),
        });
        let router = routes(fixture).with_state(app.clone());
        let mut headers = HeaderMap::new();
        headers.insert(TOKEN, "fixture".parse().unwrap());
        headers.insert("cookie", "vp=fixture".parse().unwrap());
        assert_eq!(
            api::auth(&app, &headers, &fixture()?).err().unwrap().0,
            StatusCode::UNAUTHORIZED
        );
        for (uri, header, status) in [
            ("/status/sessions", false, 401),
            ("/status/sessions?X-Plex-Token=fixture", false, 200),
            ("/library/sections", true, 200),
            ("/library/sections/bad/all", true, 404),
            ("/library/sections/123/albums", false, 401),
            ("/library/sections/123/other", false, 404),
        ] {
            let mut request = Request::builder().uri(uri).body(Body::empty()).unwrap();
            if header {
                *request.headers_mut() = headers.clone();
            }
            let response = router.clone().oneshot(request).await.unwrap();
            assert_eq!(response.status(), status);
            if status == 200 {
                assert_eq!(
                    response.headers()["content-type"],
                    "application/xml; charset=utf-8"
                );
            }
        }
        Ok(())
    }

    #[test]
    fn authentication_and_rotation() -> Result<()> {
        let mut c = Connection::open_in_memory()?;
        init(&c)?;
        let config = plex_settings(&mut c, &json!({"rotate":true}))?;
        let token = strval(&config["token"]);
        let sessions = |c: &Connection, key: &str| render(c, "/status/sessions", key, || 3);
        assert_eq!(sessions(&c, token).unwrap_err().0, StatusCode::UNAUTHORIZED);
        plex_settings(&mut c, &json!({"enabled":true}))?;
        assert_eq!(sessions(&c, token)?, r#"<MediaContainer size="3"/>"#);
        for invalid in [
            "".into(),
            format!("x{}", &token[1..]),
            format!("{}x", &token[..63]),
        ] {
            assert_eq!(
                sessions(&c, &invalid).unwrap_err().0,
                StatusCode::UNAUTHORIZED
            );
        }
        plex_settings(&mut c, &json!({"rotate":true}))?;
        assert_eq!(sessions(&c, token).unwrap_err().0, StatusCode::UNAUTHORIZED);
        Ok(())
    }

    #[test]
    fn library_statistics() -> Result<()> {
        let mut c = Connection::open_in_memory()?;
        init(&c)?;
        browse::init(&c)?;
        let config = plex_settings(&mut c, &json!({"rotate":true,"enabled":true}))?;
        let get = |c: &Connection, path: &str| render(c, path, strval(&config["token"]), || 0);
        let sections = "/library/sections";
        assert!(get(&c, sections)?.starts_with(r#"<MediaContainer size="0"><Directory "#));
        c.execute_batch(r#"INSERT INTO libs(id,kind,name) VALUES(1,'movie','<&>"'''),(2,'tv','TV'),(3,'music','Music'),(4,'video','Video'),(5,'photo','Photo');
        INSERT INTO media(lib,data) VALUES(1,'{}'),(1,'{}'),(2,'{"show":"A"}'),(2,'{"show":"A"}'),(2,'{"show":"B"}'),(3,'{"album":"One"}'),(3,'{"album":"One"}'),(3,'{}'),(4,'{}');"#)?;
        let xml = get(&c, sections)?;
        assert!(xml.contains("&lt;&amp;&gt;&quot;&apos;"));
        for (key, kind) in [
            (1, "movie"),
            (2, "show"),
            (3, "artist"),
            (4, "video"),
            (5, "photo"),
        ] {
            assert!(xml.contains(&format!(r#"key="{key}" type="{kind}""#)));
        }
        plex_settings(&mut c, &json!({"includeVideo":true}))?;
        assert!(get(&c, sections)?.contains(r#"key="4" type="movie""#));
        for (suffix, n) in [
            ("1/all", 2),
            ("2/all", 2),
            ("3/albums", 1),
            ("4/all", 1),
            ("5/all", 0),
        ] {
            assert_eq!(
                get(&c, &format!("{sections}/{suffix}"))?,
                format!(r#"<MediaContainer size="{n}" totalSize="{n}"/>"#)
            );
        }
        for suffix in ["invalid/all", "999/albums"] {
            assert_eq!(
                get(&c, &format!("{sections}/{suffix}")).unwrap_err().0,
                StatusCode::NOT_FOUND
            );
        }
        Ok(())
    }
}
