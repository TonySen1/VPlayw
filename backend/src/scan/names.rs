use super::*;

static EP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)s(\d{1,3})e(\d{1,4})").unwrap());
static YEAR: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\b(19\d\d|20\d\d)\b").unwrap());
pub(super) fn parse(stem: &str) -> V {
    let clean = stem.replace(['.', '_'], " ");
    let ep = EP.captures(&clean);
    let year = YEAR.find(&clean);
    let cut = ep
        .as_ref()
        .and_then(|c| c.get(0))
        .or(year)
        .map_or(clean.len(), |x| x.start());
    let title = clean[..cut].trim_matches([' ', '-', '(', '[', '（']);
    let part = |i: usize| {
        ep.as_ref()
            .and_then(|c| c.get(i))
            .and_then(|x| x.as_str().parse::<u32>().ok())
            .unwrap_or(0)
    };
    json!({"title":if title.is_empty(){stem}else{title},"year":year.map_or("",|x|x.as_str()),"season":part(1),"episode":part(2)})
}
static SEASON: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?:^|[\s._-])(?:season\s*|s)(\d{1,3})(?:$|\s)|第\s*(\d+)\s*季").unwrap()
});
static NOISE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)[(（]\s*(?:19|20)\d{2}\s*[)）]|电视剧|(?:4k|8k|720p|1080p|2160p|web[- .]?dl|bluray|h[.]?26[45]|hevc|hdr|mkv|mp4)\b").unwrap()
});
static NUMBER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?:^|[ ._-])(?:ep?|第)\s*(\d{1,4})|第(\d{1,4})集|^(\d{1,4})(?:$|[ ._-])")
        .unwrap()
});
pub(super) fn series(p: &Path, m: &mut V) {
    let dir = p.parent().unwrap();
    let stem = p.file_stem().unwrap().to_string_lossy();
    let mut season = num(&m["season"]);
    let mut show = String::new();
    for folder in dir.ancestors().take(2) {
        let Some(name) = folder.file_name() else {
            break;
        };
        let name = name.to_string_lossy();
        if matches!(
            name.to_lowercase().as_str(),
            "tv" | "media" | "shows" | "剧集" | "电视剧"
        ) {
            break;
        }
        if let Some(year) = YEAR.find(&name) {
            m["year"] = json!(year.as_str())
        }
        if season == 0
            && let Some(c) = SEASON.captures(&name)
        {
            season = c
                .iter()
                .skip(1)
                .flatten()
                .find_map(|s| s.as_str().parse().ok())
                .unwrap_or(0)
        }
        let clean = SEASON.replace_all(&name, " ");
        show = NOISE
            .replace_all(&clean, " ")
            .trim_matches([' ', '-', '.', '_'])
            .to_string();
        if !show.is_empty() {
            break;
        }
    }
    if num(&m["episode"]) == 0
        && let Some(c) = NUMBER.captures(&stem)
    {
        m["episode"] = json!(
            c.iter()
                .skip(1)
                .flatten()
                .find_map(|s| s.as_str().parse::<u32>().ok())
                .unwrap_or(0)
        );
        if show.is_empty() {
            show = stem[..c.get(0).unwrap().start()].trim().into();
        }
    }
    if !show.is_empty() {
        m["title"] = json!(show)
    }
    m["show"] = m["title"].clone();
    m["season"] = json!(season.max(1));
}
#[test]
fn nas_series() {
    for (path, name, season, episode, year) in [
        ("大明风华(2019) 4K/01.mp4", "大明风华", 1, 1, "2019"),
        ("庆余年2 4K/02 4K.mkv", "庆余年2", 1, 2, ""),
        (
            "庆余年2 (2024) 1080P/J.f.L.2.S02E03.1080p.DSNP.WEB-DL.AAC.2.0.H.265-BlackTV.mkv.mkv",
            "庆余年2",
            2,
            3,
            "2024",
        ),
        (
            "庆余年/Joy.of.Life.S01E01.WEB-DL.2160p.H265.AAC.mp4",
            "庆余年",
            1,
            1,
            "",
        ),
        (
            "豺狼的日子 - S01/豺狼的日子 - S01E01.mkv",
            "豺狼的日子",
            1,
            1,
            "",
        ),
        ("三体 电视剧4k/Season 2/EP01.mp4", "三体", 2, 1, ""),
        ("三体 电视剧4k/第01集.mp4", "三体", 1, 1, ""),
        ("三体 - S03/E02.mp4", "三体", 3, 2, ""),
    ] {
        let p = Path::new(path);
        let mut m = parse(p.file_stem().unwrap().to_str().unwrap());
        series(p, &mut m);
        assert_eq!(m["show"], name);
        assert_eq!(m["season"], season);
        assert_eq!(m["episode"], episode);
        assert_eq!(m["year"], year);
    }
}
