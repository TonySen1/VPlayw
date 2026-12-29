use super::*;

use super::probe::{primary_video, record_color, track_info};
#[test]
fn color_metadata() {
    for (transfer, hdr) in [
        ("smpte2084", true),
        ("arib-std-b67", true),
        ("bt709", false),
        ("unknown", false),
    ] {
        let mut m = json!({});
        record_color(
            &mut m,
            &json!({"color_transfer":transfer, "pix_fmt":"yuv420p10le", "color_primaries":"bt2020"}),
        );
        assert_eq!(m["hdr"], hdr);
        assert_eq!(m["color_transfer"], transfer);
        assert_eq!(m["pix_fmt"], "yuv420p10le");
        assert_eq!(m["color_primaries"], "bt2020");
    }
}
#[test]
fn subtitle_tracks() {
    let t = track_info(
        &json!({"tags":{"language":"chi","title":"简体"},"codec_name":"subrip","codec_type":"subtitle"}),
        0,
    );
    assert_eq!(t["label"], "中文 · 简体 (SRT)");
    for codec in ["hdmv_pgs_subtitle", "dvd_subtitle", "dvb_subtitle", "xsub"] {
        let t = track_info(&json!({"codec_name":codec,"codec_type":"subtitle"}), 2);
        assert_eq!(t["bitmap"], true);
        assert_eq!(t["sub_index"], 2);
    }
}
#[test]
fn foreign_subtitles() {
    let dir = std::env::current_dir().unwrap().join(uid());
    fs::create_dir_all(dir.join("SuBs")).unwrap();
    fs::create_dir(dir.join("Subtitles")).unwrap();
    for f in [
        "film.mp4",
        "different.srt",
        "film.SMI",
        "SuBs/film.zh.sami",
        "Subtitles/other.smi",
        "SuBs/a.ssa",
        "Subtitles/b.VTT",
        "ignored.txt",
        "other-thumb.jpg",
    ] {
        fs::write(dir.join(f), "").unwrap();
    }
    let files = Sidecars::default().movie_subtitles(&dir).unwrap();
    let (episode, art) = Sidecars::default()
        .find(
            &dir.join("film.mp4"),
            &[dir.to_string_lossy().into_owned()],
            true,
            false,
        )
        .unwrap();
    assert!(art.is_empty());
    assert_eq!(episode.len(), 2);
    assert!(episode.contains(&dir.join("SuBs/film.zh.sami")));
    assert!(episode.contains(&dir.join("film.SMI")));
    fs::remove_dir_all(&dir).unwrap();
    assert_eq!(files.len(), 6);
    assert!(files.contains(&dir.join("different.srt")));
    assert!(files.contains(&dir.join("SuBs/a.ssa")));
}
#[test]
fn ignores_embedded_cover() {
    let streams = [
        json!({"codec_type":"video","codec_name":"h264","width":1920,"height":1080}),
        json!({"codec_type":"video","codec_name":"png","width":250,"height":100,"disposition":{"attached_pic":1}}),
        json!({"codec_type":"video","codec_name":"hevc"}),
    ];
    assert_eq!(primary_video(&streams, false), Some(&streams[0]));
    assert_eq!(primary_video(&streams[1..], false), Some(&streams[2]));
    let png = json!({"codec_type":"video","codec_name":"png"});
    assert!(primary_video(std::slice::from_ref(&png), false).is_none());
    assert!(primary_video(&[png], true).is_some());
}
#[test]
fn titles() {
    let m = parse("流浪地球.2019.1080p");
    assert_eq!(m["year"], "2019");
    assert_eq!(m["title"], "流浪地球");
    assert_eq!(parse("Dune (2021)")["title"], "Dune");
}
#[test]
fn episode() {
    let m = parse("Planet.Earth.S02E03");
    assert_eq!(m["season"], 2);
    assert_eq!(m["episode"], 3);
    assert_eq!(m["title"], "Planet Earth");
}
#[test]
fn boundaries() {
    assert!(root(Path::new(".")).is_err());
    assert!(safe_file(Path::new("Cargo.toml"), &[".".into()]).is_err());
}
#[test]
fn missing_guard_and_grace() -> Result<()> {
    let c = Connection::open_in_memory()?;
    crate::init(&c)?;
    let dir = std::env::temp_dir().join(uid());
    fs::create_dir(&dir)?;
    let lib = json!({"id":1,"name":"NAS","kind":"tv","roots":[dir]});
    c.execute(
        "INSERT INTO libs VALUES(1,'NAS','tv',?)",
        [lib["roots"].to_string()],
    )?;
    c.execute_batch("INSERT INTO users(id,name) VALUES(1,'viewer')")?;
    let mut existing = HashMap::new();
    for id in 1..=12 {
        let path = dir.join(format!("{id}.mp4")).to_string_lossy().into_owned();
        c.execute(
            "INSERT INTO media(id,lib,path,data) VALUES(?,1,?,'{}')",
            params![id, path],
        )?;
        c.execute("INSERT INTO progress VALUES(1,?,42,0,100)", [id])?;
        existing.insert(
            path,
            Existing {
                id,
                stamp: String::new(),
                code: String::new(),
                reuse: false,
            },
        );
    }
    let mut status = Status::default();
    let mut found = HashSet::new();
    // Feed an actual empty directory to the production walk without a /media mount.
    scan_library(
        &c,
        &ScanConfig::read(&c)?,
        &mut status,
        &lib,
        |p| Ok(p.canonicalize()?),
        |_| Ok(()),
    )?;
    assert_eq!(status.count, 0);
    assert!(status.warnings.iter().any(|w| w.contains("暂停自动删除")));
    for i in 1..=6 {
        found.insert(dir.join(format!("{i}.mp4")).to_string_lossy().into_owned());
    }
    for _ in 0..2 {
        reconcile(&c, &lib, &existing, &found, true, &mut status)?;
    }
    let count = || {
        c.query_row(
            "SELECT count(*) FROM media JOIN progress ON media.id=progress.media WHERE pos=42",
            [],
            |r| r.get::<_, i64>(0),
        )
    };
    assert_eq!(count()?, 12);
    for i in 7..=11 {
        found.insert(dir.join(format!("{i}.mp4")).to_string_lossy().into_owned());
    }
    reconcile(&c, &lib, &existing, &found, true, &mut status)?;
    assert_eq!(count()?, 12);
    reconcile(&c, &lib, &existing, &found, true, &mut status)?;
    assert_eq!(count()?, 11);
    fs::remove_dir(&dir)?;
    scan_library(&c, &ScanConfig::read(&c)?, &mut status, &lib, root, |_| {
        Ok(())
    })?;
    assert_eq!(count()?, 11);
    Ok(())
}
