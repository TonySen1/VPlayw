use super::*;
use api::{User, auth, media};
use futures_util::{StreamExt, stream::unfold};
use std::{
    process::{Child, Stdio},
    sync::atomic::{AtomicBool, Ordering},
};
use tower::ServiceExt;

mod assets;
mod hls;
mod session;
mod stream;
mod subtitles;

use assets::serve;
pub use assets::{asset, avatar, cache_control, local};
use hls::{direct_stream, regulate, transcode};
pub use session::{clear, control, open, reaper};
pub use stream::stream;
use subtitles::sami_vtt;

pub struct Slot {
    pub user: i64,
    encoding: AtomicBool,
    session: Mutex<Session>,
}
struct Session {
    id: i64,
    info: V,
    last: Instant,
    dir: Option<PathBuf>,
    child: Option<Child>,
    stderr: Option<std::thread::JoinHandle<String>>,
    fallback: Option<Retry>,
    active: Arc<AtomicBool>,
    offset: f64,
    produced: Arc<std::sync::atomic::AtomicU64>,
    suspended: bool,
}
struct Retry {
    path: PathBuf,
    request: V,
    media: V,
    config: Settings,
}
