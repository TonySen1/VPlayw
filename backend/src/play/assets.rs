use super::*;

pub fn cache_control(uri: &axum::http::Uri) -> &'static str {
    if uri.query().is_some_and(|q| {
        q.split('&')
            .any(|p| p.strip_prefix("v=").is_some_and(|v| !v.is_empty()))
    }) {
        "private, max-age=604800"
    } else {
        "private, no-store"
    }
}
pub(super) async fn serve(
    p: PathBuf,
    req: Request,
    mime: Option<&str>,
    active: Option<Arc<AtomicBool>>,
) -> Result<Response> {
    let cache = if mime == Some("image/jpeg") && !req.uri().path().contains("/local/") {
        cache_control(req.uri())
    } else {
        "private, no-store"
    };
    let res = ServeFile::new(p).oneshot(req).await.unwrap();
    let (mut parts, body) = res.into_parts();
    parts
        .headers
        .insert("cache-control", cache.parse().unwrap());
    if let Some(mime) = mime {
        parts.headers.insert("content-type", mime.parse().unwrap());
    }
    let stream = Body::new(body).into_data_stream();
    let guarded = unfold(stream, move |mut stream| {
        let active = active.clone();
        async move {
            if active.is_some_and(|a| !a.load(Ordering::Acquire)) {
                return None;
            }
            stream.next().await.map(|v| (v, stream))
        }
    });
    Ok(Response::from_parts(parts, Body::from_stream(guarded)))
}
pub async fn asset(
    State(app): State<App>,
    Param((id, name)): Param<(i64, String)>,
    req: Request,
) -> Result<Response> {
    let headers = req.headers().clone();
    let background = name == "bg";
    let art = background || name == "cover";
    let (p, m) = tokio::task::spawn_blocking(move || {
        let c = db()?;
        let u = auth(&app, &headers, &c)?;
        if !art {
            return media(&c, &u, id);
        }
        let (_, m, _) = api::record(&c, &u, id)?;
        let custom = m[if background {
            "customBg"
        } else {
            "customCover"
        }]
        .as_str();
        let code = custom.unwrap_or(strval(&m["art"]));
        let mut file = scan::art_path(code, background)?;
        if background && custom.is_none() && m["kind"] == "music" && !file.is_file() {
            file = scan::art_path(m["customCover"].as_str().unwrap_or(code), false)?;
        }
        if !file.canonicalize()?.starts_with("/config/art") {
            return Err(denied());
        }
        Ok((file, m))
    })
    .await??;
    if art {
        return serve(p, req, Some("image/jpeg"), None).await;
    }
    let i = name.parse::<usize>().map_err(|_| denied())?;
    let t = m["subs"].get(i).ok_or_else(denied)?.clone();
    let data = tokio::task::spawn_blocking(move || {
        let mut cmd = Command::new("ffmpeg");
        cmd.args([
            "-v",
            "error",
            "-nostdin",
            "-protocol_whitelist",
            "file,pipe",
        ]);
        if t["external"] == true {
            let dir = p.parent().unwrap();
            let file = scan::safe_file(
                &dir.join(t["path"].as_str().unwrap_or_else(|| strval(&t["label"]))),
                &[dir.to_string_lossy().into_owned()],
            )?;
            if file
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("smi") || e.eq_ignore_ascii_case("sami"))
            {
                if file.metadata()?.len() > 10 * 1024 * 1024 {
                    return Err(bad("SMI 字幕超过 10 MB"));
                }
                return sami_vtt(&fs::read(file)?);
            }
            cmd.args(["-format_whitelist", "srt,ass,webvtt", "-i"])
                .arg(file);
        } else {
            cmd.args(["-format_whitelist", scan::FORMATS, "-i"])
                .arg(p)
                .args(["-map", &format!("0:{}", num(&t["index"]))]);
        }
        scan::run(cmd.args(["-f", "webvtt", "pipe:1"]), 45)
    })
    .await??;
    Ok((
        [
            ("content-type", "text/vtt; charset=utf-8"),
            ("cache-control", "no-store"),
        ],
        data,
    )
        .into_response())
}
pub async fn avatar(
    State(app): State<App>,
    Param(id): Param<i64>,
    req: Request,
) -> Result<Response> {
    let headers = req.headers().clone();
    let file = tokio::task::spawn_blocking(move || {
        let c = db()?;
        auth(&app, &headers, &c)?;
        let token: String = c
            .query_row("SELECT avatar FROM users WHERE id=?", [id], |r| r.get(0))
            .optional()?
            .ok_or_else(denied)?;
        if token.len() != 32 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(denied());
        }
        let file = PathBuf::from(format!("/config/art/avatar-{token}.jpg"));
        if !file.canonicalize()?.starts_with("/config/art") {
            return Err(denied());
        }
        Ok(file)
    })
    .await??;
    serve(file, req, Some("image/jpeg"), None).await
}
pub async fn local(
    State(app): State<App>,
    Param((id, idx)): Param<(i64, usize)>,
    req: Request,
) -> Result<Response> {
    let h = req.headers().clone();
    let file = tokio::task::spawn_blocking(move || -> Result<PathBuf> {
        let c = db()?;
        let user = auth(&app, &h, &c)?;
        if !user.admin {
            return Err(denied());
        }
        let (path, _) = media(&c, &user, id)?;
        scan::candidates(&c, id, &path)?
            .into_iter()
            .nth(idx)
            .map(|x| x.file)
            .ok_or_else(denied)
    })
    .await??;
    let mime = match file
        .extension()
        .unwrap()
        .to_string_lossy()
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => "image/png",
        "webp" => "image/webp",
        _ => "image/jpeg",
    };
    let mut res = serve(file, req, Some(mime), None).await?;
    res.headers_mut()
        .insert("x-content-type-options", "nosniff".parse().unwrap());
    Ok(res)
}

#[test]
fn private_image_cache() {
    assert_eq!(
        cache_control(&"/asset/1/cover?x=1&v=abc".parse().unwrap()),
        "private, max-age=604800"
    );
    for path in [
        "/asset/1/bg",
        "/chapter/1/1?v=",
        "/asset/avatar/1?preview=1",
    ] {
        assert_eq!(cache_control(&path.parse().unwrap()), "private, no-store");
    }
}
