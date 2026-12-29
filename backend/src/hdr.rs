use super::*;

pub const TIMEOUT: u64 = 15;
pub const BT2390: &str = "format=nv12:p=bt709:t=bt709:m=bt709:tonemap=bt2390:peak=100:desat=0";

pub fn cuda_filter(dimensions: &str) -> String {
    format!("tonemap_cuda={BT2390},scale_cuda={dimensions}:format=nv12")
}

pub static CUDA: std::sync::LazyLock<bool> = std::sync::LazyLock::new(|| {
    with_sample(false, |sample| {
        let mut cmd = Command::new("ffmpeg");
        cmd.args(["-hwaccel", "cuda", "-hwaccel_output_format", "cuda", "-i"])
            .arg(sample)
            .args([
                "-vf",
                &cuda_filter("w=320:h=180"),
                "-frames:v",
                "1",
                "-c:v",
                "h264_nvenc",
                "-f",
                "null",
                "-",
            ]);
        scan::run(&mut cmd, TIMEOUT).is_ok()
    })
});

pub fn with_sample<T>(fallback: T, probe: impl FnOnce(&Path) -> T) -> T {
    // A raw color source lacks the mastering metadata needed by VAAPI VPP.
    let sample = std::env::temp_dir().join(format!("{}.hevc", uid()));
    let generated = scan::run(Command::new("ffmpeg").args([
        "-n", "-f", "lavfi", "-i", "color=size=640x360,format=yuv420p10le",
        "-frames:v", "1", "-c:v", "libx265", "-preset", "ultrafast",
        "-x265-params", "pools=none:frame-threads=1:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc:master-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,1):max-cll=1000,400",
    ]).arg(&sample), 5);
    let result = if generated.is_ok() {
        probe(&sample)
    } else {
        fallback
    };
    let _ = fs::remove_file(sample);
    result
}
