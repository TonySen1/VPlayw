use super::*;

fn segment_mime(name: &str) -> Option<&'static str> {
    match name {
        "index.m3u8" => Some("application/vnd.apple.mpegurl"),
        "init.mp4" => Some("video/mp4"),
        _ => {
            let (index, ext) = name.split_once('.')?;
            if index.len() != 7 || !index.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            match ext {
                "ts" => Some("video/mp2t"),
                "m4s" => Some("video/iso.segment"),
                _ => None,
            }
        }
    }
}
#[test]
fn segment_paths() {
    for name in ["init.mp4", "0000001.m4s", "1234567.ts", "index.m3u8"] {
        assert!(segment_mime(name).is_some());
    }
    for name in [
        "../init.mp4",
        "1.m4s",
        "00000000.m4s",
        "000000a.m4s",
        "1234567.mp4",
        "1234567.m4s.tmp",
    ] {
        assert!(segment_mime(name).is_none());
    }
}
pub async fn stream(
    State(app): State<App>,
    Param((sid, name)): Param<(String, String)>,
    req: Request,
) -> Result<Response> {
    let headers = req.headers().clone();
    let manifest = name == "index.m3u8";
    let (mut p, active, mime, slot) = tokio::task::spawn_blocking(move || {
        let c = db()?;
        let u = auth(&app, &headers, &c)?;
        let slot = app
            .sessions
            .lock()
            .unwrap()
            .get(&sid)
            .cloned()
            .ok_or_else(denied)?;
        if slot.user != u.id {
            return Err(denied());
        }
        let (id, dir, active) = {
            let s = slot.session.lock().unwrap();
            (s.id, s.dir.clone(), s.active.clone())
        };
        let (path, mime) = if let Some(dir) = dir {
            api::record(&c, &u, id)?;
            let file = if manifest {
                name.as_str()
            } else {
                let generation = dir
                    .file_name()
                    .and_then(|x| x.to_str())
                    .ok_or_else(denied)?;
                name.strip_prefix(generation)
                    .and_then(|x| x.strip_prefix('-'))
                    .ok_or_else(denied)?
            };
            (
                dir.join(&name),
                Some(segment_mime(file).ok_or_else(denied)?),
            )
        } else if name == "file" {
            (media(&c, &u, id)?.0, None)
        } else {
            return Err(denied());
        };
        Ok((path, active, mime, Arc::downgrade(&slot)))
    })
    .await??;
    if mime.is_some() {
        // Allow slow NAS startup to complete before the client first-byte deadline.
        let attempts = if manifest { 475 } else { 188 };
        for attempt in 0..attempts {
            if !active.load(Ordering::Acquire) {
                return Err(denied());
            }
            if tokio::fs::try_exists(&p).await? {
                break;
            }
            if manifest
                && let Some(slot) = slot.upgrade()
                && let Ok(s) = slot.session.try_lock()
                && let Some(dir) = &s.dir
            {
                p = dir.join("index.m3u8");
            }
            tokio::time::sleep(Duration::from_millis(if attempt < 50 { 25 } else { 100 })).await;
        }
    }
    serve(p, req, mime, Some(active)).await
}
