use super::*;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Rate {
    Bitrate,
    Cqp,
}

#[derive(Clone, Copy)]
pub struct Capabilities {
    pub rate: Rate,
    pub hdr: Hdr,
}

pub static CAPS: std::sync::LazyLock<Option<Capabilities>> = std::sync::LazyLock::new(|| {
    let rate = select_rate(probe_rate)?;
    let hdr = hdr::with_sample(Hdr::Software, |sample| {
        select_hdr(|mode| {
            let mut cmd = Command::new("ffmpeg");
            device(&mut cmd, true);
            cmd.arg("-i")
                .arg(sample)
                .args(["-vf", &filter("w=320:h=180", mode)]);
            encode(&mut cmd, rate, hdr::TIMEOUT)
        })
    });
    eprintln!("VAAPI h264_vaapi {rate:?}, HDR10 tone mapping: {hdr:?}");
    Some(Capabilities { rate, hdr })
});

fn select_rate(test: impl FnMut(&Rate) -> bool) -> Option<Rate> {
    [Rate::Bitrate, Rate::Cqp].into_iter().find(test)
}

pub fn rate_args(cmd: &mut Command, mode: Rate, rate: i64) {
    match mode {
        Rate::Bitrate => {
            let kb = format!("{rate}k");
            cmd.args([
                "-b:v",
                &kb,
                "-maxrate",
                &kb,
                "-bufsize",
                &format!("{}k", rate * 2),
            ]);
        }
        Rate::Cqp => {
            cmd.args(["-rc_mode", "CQP", "-qp", "23"]);
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Hdr {
    OpenCl,
    Vaapi,
    Software,
}

fn select_hdr(mut probe: impl FnMut(Hdr) -> bool) -> Hdr {
    [Hdr::OpenCl, Hdr::Vaapi]
        .into_iter()
        .find(|&mode| probe(mode))
        .unwrap_or(Hdr::Software)
}

pub fn filter(dimensions: &str, mode: Hdr) -> String {
    match mode {
        Hdr::OpenCl => format!(
            "scale_vaapi={dimensions}:format=p010,hwmap=derive_device=opencl,tonemap_opencl={opts},hwmap=derive_device=vaapi:reverse=1",
            opts = hdr::BT2390
        ),
        Hdr::Vaapi => format!(
            "tonemap_vaapi=format=nv12:matrix=bt709:primaries=bt709:transfer=bt709,{}",
            scale(dimensions)
        ),
        Hdr::Software => unreachable!("software HDR requires CPU frames"),
    }
}

pub fn scale(dimensions: &str) -> String {
    format!("scale_vaapi={dimensions}:format=nv12")
}

pub fn device(cmd: &mut Command, decode: bool) {
    cmd.args(["-vaapi_device", "/dev/dri/renderD128"]);
    if decode {
        cmd.args(["-hwaccel", "vaapi", "-hwaccel_output_format", "vaapi"]);
    }
}

fn encode(cmd: &mut Command, rate: Rate, timeout: u64) -> bool {
    cmd.args(["-frames:v", "1", "-c:v", "h264_vaapi"]);
    rate_args(cmd, rate, 1500);
    scan::run(cmd.args(["-f", "null", "-"]), timeout).is_ok()
}

fn probe_rate(rate: &Rate) -> bool {
    let mut cmd = Command::new("ffmpeg");
    device(&mut cmd, false);
    cmd.args([
        "-f",
        "lavfi",
        "-i",
        "color=size=640x360",
        "-vf",
        &format!("format=nv12,hwupload,{}", scale("w=320:h=180")),
    ]);
    encode(&mut cmd, *rate, 5)
}

#[test]
fn hdr_priority() {
    assert_eq!(select_hdr(|_| true), Hdr::OpenCl);
    assert_eq!(select_hdr(|mode| mode == Hdr::Vaapi), Hdr::Vaapi);
    assert_eq!(select_hdr(|_| false), Hdr::Software);
    assert_eq!(
        filter("w=1920:h=804", Hdr::OpenCl),
        "scale_vaapi=w=1920:h=804:format=p010,hwmap=derive_device=opencl,tonemap_opencl=format=nv12:p=bt709:t=bt709:m=bt709:tonemap=bt2390:peak=100:desat=0,hwmap=derive_device=vaapi:reverse=1"
    );
}

#[test]
fn vaapi_hdr_command() {
    let mut cmd = Command::new("ffmpeg");
    device(&mut cmd, true);
    cmd.args(["-vf", &filter("w=1920:h=1080", Hdr::Vaapi)]);
    let args = cmd.get_args().collect::<Vec<_>>();
    assert_eq!(
        &args[2..6],
        ["-hwaccel", "vaapi", "-hwaccel_output_format", "vaapi"]
    );
    assert_eq!(
        args[7],
        "tonemap_vaapi=format=nv12:matrix=bt709:primaries=bt709:transfer=bt709,scale_vaapi=w=1920:h=1080:format=nv12"
    );
}

#[test]
fn cqp_only_driver() {
    assert_eq!(select_rate(|_| true), Some(Rate::Bitrate));
    assert_eq!(select_rate(|_| false), None);
    let mode = select_rate(|r| *r == Rate::Cqp).unwrap();
    let mut cmd = Command::new("ffmpeg");
    rate_args(&mut cmd, mode, 4000);
    assert_eq!(
        cmd.get_args().collect::<Vec<_>>(),
        ["-rc_mode", "CQP", "-qp", "23"]
    );
}
