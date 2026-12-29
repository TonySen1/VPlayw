use super::*;
use std::{
    collections::hash_map::DefaultHasher,
    hash::{Hash, Hasher},
    sync::{LazyLock, mpsc},
};
use tower::ServiceExt;
const ROOT: &str = "/config/art/trickplay";
struct Job {
    file: PathBuf,
    key: String,
    duration: f64,
}
enum StateEntry {
    Pending,
    Failed(Instant),
}
// Ready entries live on disk as an atomically published manifest and JPEG.
static ACTIVE: LazyLock<Mutex<HashMap<String, StateEntry>>> = LazyLock::new(Default::default);
static WORK: LazyLock<mpsc::SyncSender<Job>> = LazyLock::new(|| {
    let (tx, rx) = mpsc::sync_channel::<Job>(8);
    std::thread::spawn(move || {
        for j in rx {
            if let Err(e) = generate(&j) {
                eprintln!("preview: {}", e.1);
                ACTIVE
                    .lock()
                    .unwrap()
                    .insert(j.key, StateEntry::Failed(Instant::now()));
            } else {
                ACTIVE.lock().unwrap().remove(&j.key);
            }
        }
    });
    tx
});
pub(super) fn key(c: &Connection, id: i64) -> Result<String> {
    let (path, stamp): (String, String) =
        c.query_row("select path,stamp from media where id=?", [id], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })?;
    let mut h = DefaultHasher::new();
    (path, stamp).hash(&mut h);
    Ok(format!("{id}-{:016x}", h.finish()))
}
fn generate(j: &Job) -> Result<()> {
    use wait_timeout::ChildExt;
    fs::create_dir_all(ROOT)?;
    let base = format!("{ROOT}/{}", j.key);
    let step = (j.duration / 239.).max(0.25);
    let log = fs::File::create(format!("{base}.log"))?;
    let mut child=Command::new("ffmpeg").args(["-nostdin","-nostats","-y","-threads","2","-skip_frame","nokey","-protocol_whitelist","file","-format_whitelist",scan::FORMATS,"-i"]).arg(&j.file)
 .args(["-map","0:V:0","-an","-sn","-vf",&format!("setpts=PTS-STARTPTS,select='isnan(prev_selected_t)+gte(t-prev_selected_t,{step})',scale=160:90,showinfo,tile=16x15"),"-frames:v","1","-q:v","4"]).arg(format!("{base}.jpg")).stderr(log).spawn()?;
    let success = match child.wait_timeout(Duration::from_secs(600))? {
        None => {
            let _ = child.kill();
            child.wait()?;
            false
        }
        Some(status) => status.success(),
    };
    let log = fs::read_to_string(format!("{base}.log"))?;
    let _ = fs::remove_file(format!("{base}.log"));
    if !success {
        let _ = fs::remove_file(format!("{base}.jpg"));
        return Err(bad("抽帧失败"));
    }
    let frames: Vec<_> = log
        .lines()
        .filter_map(|s| {
            s.split_once("pts_time:")?
                .1
                .split_whitespace()
                .next()?
                .parse::<f64>()
                .ok()
        })
        .take(240)
        .enumerate()
        .map(|(i, t)| json!({"time":t,"x":i%16*160,"y":i/16*90}))
        .collect();
    if !frames.is_empty() && fs::metadata(format!("{base}.jpg"))?.len() > 0 {
        fs::write(
            format!("{base}.tmp"),
            json!({"key":j.key,"frames":frames}).to_string(),
        )?;
        fs::rename(format!("{base}.tmp"), format!("{base}.json"))?;
    } else {
        return Err(bad("未生成有效预览帧"));
    }
    Ok(())
}
pub fn request(c: &Connection, u: &api::User, id: i64) -> Result<V> {
    if !Settings::read(c)?.trickplay {
        return Ok(json!({"disabled":true}));
    }
    let k = key(c, id)?;
    api::record(c, u, id)?;
    if let Ok(raw) = fs::read(format!("{ROOT}/{k}.json"))
        && Path::new(&format!("{ROOT}/{k}.jpg")).exists()
    {
        let mut result: V = serde_json::from_slice(&raw)?;
        result["status"] = json!("ready");
        return Ok(result);
    }
    let mut active = ACTIVE.lock().unwrap();
    active.retain(|_,state|!matches!(state,StateEntry::Failed(at) if at.elapsed()>=Duration::from_secs(600)));
    match active.get(&k) {
        Some(StateEntry::Failed(_)) => return Ok(json!({"failed":true,"status":"failed"})),
        Some(StateEntry::Pending) => return Ok(json!({"pending":true,"status":"pending"})),
        None => {}
    }
    drop(active);
    let (file, m) = api::media(c, u, id)?;
    let mut active = ACTIVE.lock().unwrap();
    if !active.contains_key(&k) {
        active.insert(k.clone(), StateEntry::Pending);
        if WORK
            .try_send(Job {
                file,
                key: k.clone(),
                duration: m["duration"].as_f64().unwrap_or_default(),
            })
            .is_err()
        {
            active.remove(&k);
        }
    }
    Ok(json!({"pending":true,"status":"pending"}))
}
pub async fn image(
    State(app): State<App>,
    Param((id, k)): Param<(i64, String)>,
    req: Request,
) -> Result<Response> {
    let headers = req.headers().clone();
    let check = k.clone();
    tokio::task::spawn_blocking(move || {
        let k = check;
        let c = db()?;
        let u = api::auth(&app, &headers, &c)?;
        if !Settings::read(&c)?.trickplay || key(&c, id)? != k {
            return Err(denied());
        }
        api::record(&c, &u, id)?;
        Ok(())
    })
    .await??;
    Ok(ServeFile::new(format!("{ROOT}/{k}.jpg"))
        .oneshot(req)
        .await
        .unwrap()
        .into_response())
}
pub fn stats() -> Result<V> {
    fs::create_dir_all(ROOT)?;
    let mut bytes = 0;
    let mut count = 0;
    for f in fs::read_dir(ROOT)?.flatten() {
        bytes += f.metadata()?.len();
        if f.path().extension().is_some_and(|e| e == "json") {
            count += 1
        }
    }
    Ok(json!({"bytes":bytes,"count":count}))
}
pub fn clean(c: &Connection) -> Result<()> {
    let Ok(dir) = fs::read_dir(ROOT) else {
        return Ok(());
    };
    for f in dir.flatten() {
        let p = f.path();
        let Some(k) = p.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if matches!(
            p.extension().and_then(|e| e.to_str()),
            Some("jpg" | "json" | "log" | "tmp")
        ) && let Some(id) = k.split('-').next().and_then(|s| s.parse().ok())
            && !ACTIVE.lock().unwrap().contains_key(k)
            && f.metadata()?
                .modified()?
                .elapsed()
                .unwrap_or_default()
                .as_secs()
                > 3600
            && key(c, id).ok().as_deref() != Some(k)
        {
            let _ = fs::remove_file(p);
        }
    }
    Ok(())
}
fn vaapi_mapping(mode: vaapi::Hdr) -> &'static str {
    match mode {
        vaapi::Hdr::OpenCl => "tonemap_opencl (BT.2390)",
        vaapi::Hdr::Vaapi => "tonemap_vaapi",
        vaapi::Hdr::Software => "HDR 软件映射",
    }
}

fn nvenc_mapping(cuda: bool) -> &'static str {
    if cuda {
        "tonemap_cuda (BT.2390)"
    } else {
        "HDR 软件映射"
    }
}

#[test]
fn hdr_diagnostics() {
    assert_eq!(
        vaapi_mapping(vaapi::Hdr::OpenCl),
        "tonemap_opencl (BT.2390)"
    );
    assert_eq!(vaapi_mapping(vaapi::Hdr::Vaapi), "tonemap_vaapi");
    assert_eq!(vaapi_mapping(vaapi::Hdr::Software), "HDR 软件映射");
    assert_eq!(nvenc_mapping(true), "tonemap_cuda (BT.2390)");
    assert_eq!(nvenc_mapping(false), "HDR 软件映射");
}

pub fn probe(out: &mut V) {
    out["gpu"] = json!(
        scan::run(
            Command::new("nvidia-smi").args(["--query-gpu=name", "--format=csv,noheader"]),
            5
        )
        .ok()
        .map(|r| String::from_utf8_lossy(&r).trim().to_owned())
        .unwrap_or_else(|| "未检测到 NVIDIA GPU".into())
    );
    let mut encoders = vec!["CPU"];
    for name in ["h264_nvenc", "h264_qsv"] {
        let mut cmd = Command::new("ffmpeg");
        cmd.args(["-f", "lavfi", "-i", "color=size=320x240"]);
        if scan::run(
            cmd.args(["-frames:v", "1", "-c:v", name, "-f", "null", "-"]),
            5,
        )
        .is_ok()
        {
            encoders.push(name);
            if name == "h264_nvenc" {
                encoders.push(nvenc_mapping(*hdr::CUDA));
            }
        }
    }
    if let Some(caps) = *vaapi::CAPS {
        encoders.push(match caps.rate {
            vaapi::Rate::Bitrate => "h264_vaapi (码率控制)",
            vaapi::Rate::Cqp => "h264_vaapi (仅 CQP)",
        });
        encoders.push(vaapi_mapping(caps.hdr));
    }
    out["encoders"] = json!(encoders.join(" · "));
}
