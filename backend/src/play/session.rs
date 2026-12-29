use super::*;

impl Drop for Session {
    fn drop(&mut self) {
        self.active.store(false, Ordering::Release);
        let child = self.child.take();
        let root = self.dir.take().and_then(|p| p.parent().map(Path::to_owned));
        if child.is_some() || root.is_some() {
            tokio::task::spawn_blocking(move || {
                if let Some(mut child) = child {
                    if let Err(e) = child.kill() {
                        eprintln!("FFmpeg kill: {e}")
                    }
                    if let Err(e) = child.wait() {
                        eprintln!("FFmpeg wait: {e}")
                    }
                }
                if let Some(root) = root
                    && let Err(e) = fs::remove_dir_all(&root)
                {
                    eprintln!("清理 {} 失败: {e}", root.display());
                }
            });
        }
    }
}
fn check_encoder(sid: &str, s: &mut Session) {
    let Some(child) = &mut s.child else { return };
    let status = match child.try_wait() {
        Ok(Some(status)) => status,
        Ok(None) => {
            if let Err(e) = regulate(s) {
                eprintln!("HLS: {}", e.1);
            }
            return;
        }
        Err(e) => {
            eprintln!("FFmpeg wait: {e}");
            return;
        }
    };
    s.child = None;
    let detail = s
        .stderr
        .take()
        .and_then(|task| task.join().ok())
        .unwrap_or_default();
    let retry = s.fallback.take();
    if status.success() {
        return;
    }
    let message = format!("FFmpeg {} exited {status}: {detail}", s.info["encoder"]);
    eprintln!("{message}");
    if let Some(mut retry) = retry {
        s.info["fallbackReason"] = json!(message);
        // A failed remux may be the first time this legacy item needs decoding.
        let _ = scan::ensure_color(&retry.path, &mut retry.media);
        if let Err(e) = transcode(
            &retry.path,
            &retry.request,
            &retry.media,
            s,
            sid,
            &retry.config,
        ) {
            eprintln!("Software retry failed: {}", e.1);
            s.info["error"] = json!(e.1);
        }
    } else {
        s.info["error"] = json!(message);
    }
}
pub fn clear(app: &Server, user: Option<i64>) {
    let retired = {
        let mut sessions = app.sessions.lock().unwrap();
        sessions
            .extract_if(|_, slot| user.is_none_or(|id| id == slot.user))
            .collect::<Vec<_>>()
    };
    drop(retired);
}
pub fn reaper(app: App) {
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(1)).await;
            if app.trigger.stopped() {
                break;
            }
            let timeout = tokio::task::spawn_blocking(|| {
                db().and_then(|c| Settings::read(&c))
                    .map_or(45, |s| s.timeout)
            })
            .await
            .unwrap_or(45);
            let snapshot = app.sessions.lock().unwrap().clone();
            for (sid, slot) in snapshot {
                let app = app.clone();
                tokio::task::spawn_blocking(move || {
                    let Ok(mut s) = slot.session.try_lock() else {
                        return;
                    };
                    if s.last.elapsed().as_secs() >= timeout || s.info["error"].is_string() {
                        app.sessions.lock().unwrap().remove(&sid);
                        return;
                    }
                    check_encoder(&sid, &mut s);
                    slot.encoding.store(s.child.is_some(), Ordering::Release);
                });
            }
        }
    });
}
pub fn open(app: &Server, c: &Connection, u: &User, v: &V, h: &HeaderMap) -> Result<V> {
    let id = num(&v["id"]);
    let (p, mut m) = media(c, u, id)?;
    let sid = uid();
    let device = h
        .get("user-agent")
        .and_then(|x| x.to_str().ok())
        .unwrap_or("Unknown");
    let direct = strval(&v["quality"]) == "direct" && v["burnSub"].is_null();
    if !direct && (v["hdrDisplay"] == false || !direct_stream(v, &m)) {
        // Keep slow storage probes outside the sessions lock.
        let _ = scan::ensure_color(&p, &mut m);
    }
    let cfg = Settings::read(c)?;
    let s = Session {
        id,
        info: json!({
            "sid":sid,"user":u.name,"device":device,
            "id":id,"art":m["art"],"customCover":m["customCover"],"title":m["title"],
            "mode":if direct{"Direct Play"}else{"HLS"},
            "bitrate":m["bitrate"],"pos":v["offset"],"duration":m["duration"]
        }),
        last: Instant::now(),
        dir: None,
        child: None,
        stderr: None,
        fallback: None,
        active: Arc::new(AtomicBool::new(true)),
        produced: Arc::default(),
        offset: 0.,
        suspended: false,
    };
    let slot = Arc::new(Slot {
        user: u.id,
        encoding: AtomicBool::new(!direct),
        session: Mutex::new(s),
    });
    let mut s = slot.session.lock().unwrap();
    let previous = strval(&v["previous"]);
    let old = {
        let mut sessions = app.sessions.lock().unwrap();
        if app.trigger.stopped() {
            return Err(bad("服务器正在关闭"));
        }
        let replacing = sessions.get(previous).filter(|x| x.user == u.id);
        let count = usize::from(replacing.is_some());
        if sessions.len() - count >= 24
            || sessions.values().filter(|x| x.user == u.id).count() - count >= 5
        {
            return Err(bad("播放会话已满"));
        }
        let encoding = |slot: &Slot| slot.encoding.load(Ordering::Acquire);
        if !direct
            && sessions
                .iter()
                .filter(|(key, x)| !(key.as_str() == previous && x.user == u.id) && encoding(x))
                .count()
                >= cfg.max_transcodes
        {
            return Err(bad("已达到并发转码上限"));
        }
        let old = if count == 1 {
            sessions.remove(previous)
        } else {
            None
        };
        sessions.insert(sid.clone(), slot.clone());
        old
    };
    drop(old);
    if !direct && let Err(e) = transcode(&p, v, &m, &mut s, &sid, &cfg) {
        app.sessions.lock().unwrap().remove(&sid);
        return Err(e);
    }
    let mode = s.info["mode"].clone();
    let encoder = s.info["encoder"].clone();
    Ok(
        json!({"mode":mode,"encoder":encoder,"sid":sid,"url":format!("/stream/{sid}/{}",if direct{"file"}else{"index.m3u8"})}),
    )
}
pub fn control(app: &Server, u: &User, op: &str, v: &V) -> Result<V> {
    if op == "activity" {
        u.require_admin()?;
        let snapshot = app.sessions.lock().unwrap().clone();
        let mut rows = snapshot
            .values()
            .filter_map(|slot| slot.session.try_lock().ok().map(|s| s.info.clone()))
            .collect::<Vec<_>>();
        rows.sort_by(|a, b| strval(&a["sid"]).cmp(strval(&b["sid"])));
        return Ok(json!(rows));
    }
    let sid = strval(&v["sid"]);
    let slot = {
        let mut sessions = app.sessions.lock().unwrap();
        let Some(slot) = sessions.get(sid).cloned() else {
            if op == "beat" {
                return Err(Error(StatusCode::GONE, "会话已结束".into()));
            }
            return Ok(json!({"ok":true}));
        };
        if u.id != slot.user && !(u.admin && op == "stop") {
            return Err(denied());
        }
        if op == "stop" {
            sessions.remove(sid);
            drop(sessions);
            return Ok(json!({"ok":true}));
        }
        slot
    };
    let mut s = slot.session.lock().unwrap();
    s.last = Instant::now();
    s.info["pos"] = v["pos"].clone();
    Ok(
        json!({"ok":true,"encoder":s.info["encoder"],"fallback":s.info["fallback"],"mode":s.info["mode"]}),
    )
}
