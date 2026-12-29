use super::*;

use notify::{Event, RecursiveMode, Watcher};
use std::sync::atomic::{AtomicBool, Ordering};
#[derive(Default)]
pub struct Queue {
    stopped: AtomicBool,
    pending: Mutex<VecDeque<i64>>,
    wake: std::sync::Condvar,
    watches: tokio::sync::Notify,
}
impl Queue {
    pub fn stopped(&self) -> bool {
        self.stopped.load(Ordering::Acquire)
    }
    pub fn shutdown(&self) {
        // Serialize with the condvar predicate so no wake-up can be lost.
        let _pending = self.pending.lock().unwrap();
        self.stopped.store(true, Ordering::Release);
        self.wake.notify_all();
        self.watches.notify_one();
    }
    pub(super) fn checkpoint(&self) -> Result<()> {
        if self.stopped() {
            Err(bad("扫描已停止"))
        } else {
            Ok(())
        }
    }
    fn delay(&self, duration: Duration) {
        let pending = self.pending.lock().unwrap();
        drop(
            self.wake
                .wait_timeout_while(pending, duration, |_| !self.stopped())
                .unwrap(),
        );
    }

    pub fn request(&self, id: i64) {
        let mut pending = self.pending.lock().unwrap();
        if id == 0 {
            pending.clear();
        }
        if !pending.contains(&0) && !pending.contains(&id) {
            pending.push_back(id);
        }
        self.wake.notify_one();
    }
    pub fn reconfigure(&self) {
        self.watches.notify_one();
    }
    fn next(&self, timeout: Duration) -> i64 {
        let pending = self.pending.lock().unwrap();
        let (q, _) = self
            .wake
            .wait_timeout_while(pending, timeout, |q| q.is_empty() && !self.stopped())
            .unwrap();
        if q.is_empty() {
            return 0;
        }
        drop(q);
        // Keep the first intent pending during the debounce period.
        self.delay(Duration::from_millis(400));
        self.pending.lock().unwrap().pop_front().unwrap_or_default()
    }
    pub(super) fn priority(&self, current: i64) -> Option<i64> {
        let mut q = self.pending.lock().unwrap();
        let i = q.iter().position(|id| *id != 0 && *id != current)?;
        q.remove(i)
    }
}
fn watcher(app: App) -> Result<Option<notify::RecommendedWatcher>> {
    let c = db()?;
    if !Settings::read(&c)?.watch {
        return Ok(None);
    }
    let events = app.clone();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
        let Ok(e) = event else { return };
        if !e.kind.is_access() && (e.paths.is_empty() || e.paths.iter().any(|p| !ignored_path(p))) {
            // Non-recursive watches need to follow new and moved directory trees.
            if (e.kind.is_create()
                || matches!(
                    e.kind,
                    notify::EventKind::Modify(notify::event::ModifyKind::Name(_))
                ))
                && e.paths.iter().any(|p| !ignored_path(p) && p.is_dir())
            {
                events.trigger.reconfigure();
            }
            events.trigger.request(0);
        }
    })
    .map_err(|_| bad("无法启动文件监听"))?;
    let mut paths = HashSet::new();
    for lib in api::libraries(&c)? {
        for folder in serde_json::from_value::<Vec<String>>(lib["roots"].clone())? {
            let Ok(path) = root(Path::new(&folder)) else {
                continue;
            };
            let mut pending = vec![path];
            while let Some(path) = pending.pop() {
                if app.trigger.stopped() {
                    return Ok(None);
                }
                if !paths.insert(path.clone()) {
                    continue;
                }
                if let Err(e) = watcher.watch(&path, RecursiveMode::NonRecursive) {
                    eprintln!("监听 {} 失败: {e}", path.display());
                    if matches!(e.kind, notify::ErrorKind::MaxFilesWatch) {
                        return Ok(Some(watcher));
                    }
                }
                if let Ok(entries) = fs::read_dir(path) {
                    for child in entries.flatten() {
                        if !ignored(&child.file_name())
                            && child.file_type().is_ok_and(|t| t.is_dir())
                        {
                            pending.push(child.path());
                        }
                    }
                }
            }
        }
    }
    Ok(Some(watcher))
}
pub fn start(app: App, populated: bool) -> [thread::JoinHandle<()>; 2] {
    let watch_app = app.clone();
    let runtime = tokio::runtime::Handle::current();
    let watch = thread::spawn(move || {
        while !watch_app.trigger.stopped() {
            let _watcher = watcher(watch_app.clone()).map_err(|e| eprintln!("{}", e.1));
            runtime.block_on(watch_app.trigger.watches.notified());
        }
    });
    let scanner = thread::spawn(move || {
        let mut only = 0;
        if populated {
            app.trigger.delay(Duration::from_secs(3));
            // Startup covers requests queued before the first snapshot.
            app.trigger.pending.lock().unwrap().clear();
        }
        while !app.trigger.stopped() {
            app.scan.lock().unwrap().running = true;
            let mut s = Status::default();
            if let Err(e) = scan(&mut s, only, &app.trigger) {
                s.warnings.push(e.1)
            }
            if app.trigger.stopped() {
                break;
            }
            s.finished = now();
            *app.scan.lock().unwrap() = s;
            let minutes = db()
                .and_then(|c| setting(&c, "interval"))
                .ok()
                .and_then(|v| v.parse::<u64>().ok())
                .unwrap_or(30)
                .clamp(1, 1440);
            only = app.trigger.next(Duration::from_secs(minutes * 60));
        }
    });
    [watch, scanner]
}
#[test]
fn queue_merges_and_prioritizes() {
    let q = Queue::default();
    for id in 1..=50 {
        q.request(id);
        q.request(id);
    }
    assert_eq!(q.priority(1), Some(2));
    assert_eq!(q.pending.lock().unwrap().len(), 49);
    q.request(0);
    q.request(1);
    assert_eq!(q.pending.lock().unwrap().len(), 1);
    assert_eq!(q.next(Duration::ZERO), 0);
}

#[test]
fn shutdown_interrupts_queue_and_scan() {
    let queue = Queue::default();
    queue.shutdown();
    assert!(queue.checkpoint().is_err());
    assert_eq!(queue.next(Duration::from_secs(1)), 0);
}
