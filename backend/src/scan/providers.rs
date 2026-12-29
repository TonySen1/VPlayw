use super::*;

pub(super) fn nfo(path: &Path, m: &mut V) -> Result<()> {
    let mut data = String::new();
    fs::File::open(path)?
        .take(2 << 20)
        .read_to_string(&mut data)?;
    let doc = roxmltree::Document::parse(&data).map_err(|_| bad("NFO 格式错误"))?;
    let tags = |tag: &str| {
        doc.root_element()
            .children()
            .filter(|x| x.has_tag_name(tag))
            .filter_map(|x| x.text())
            .collect::<Vec<_>>()
            .join(" / ")
    };
    for (key, tag) in [
        ("title", "title"),
        ("overview", "plot"),
        ("year", "year"),
        ("genre", "genre"),
        ("album", "album"),
        ("artist", "artist"),
        ("director", "director"),
    ] {
        let s = tags(tag);
        if !s.is_empty() {
            m[key] = json!(s)
        }
    }
    let rating = tags("mpaa");
    m["age"] = json!(match rating.as_str() {
        "G" | "TV-G" => 0,
        "PG" | "TV-PG" => 8,
        "PG-13" => 13,
        "TV-14" => 14,
        "R" => 17,
        _ => tags("agerating")
            .parse::<i32>()
            .map(|n| n.clamp(0, 18))
            .unwrap_or(-1),
    });
    if m["age"] == -1 {
        m["age"] = V::Null;
    }
    m["cast"] = json!(
        doc.descendants()
            .filter(|x| x.has_tag_name("actor"))
            .filter_map(|x| x.children().find(|n| n.has_tag_name("name"))?.text())
            .collect::<Vec<_>>()
    );
    Ok(())
}
fn fetch(url: &str) -> Option<Vec<u8>> {
    run(
        Command::new("curl").args(["-fsS", "--max-time", "12", url]),
        14,
    )
    .ok()
}
pub(super) fn tmdb(key: &str, m: &mut V, art: &Path, bg: &Path, language: &str) -> Option<()> {
    let kind = if m["kind"] == "tv" { "tv" } else { "movie" };
    let param = if kind == "tv" {
        "first_air_date_year"
    } else {
        "year"
    };
    let query = strval(if kind == "tv" {
        &m["show"]
    } else {
        &m["title"]
    })
    .bytes()
    .map(|b| format!("%{b:02X}"))
    .collect::<String>();
    let call = |path: String| {
        serde_json::from_slice::<V>(&fetch(&format!(
            "https://api.themoviedb.org/3/{path}&api_key={key}&language={language}"
        ))?)
        .ok()
    };
    let search = call(format!(
        "search/{kind}?query={query}&{param}={}",
        strval(&m["year"])
    ))?;
    let id = search["results"][0]["id"].as_u64()?;
    let detail = call(format!("{kind}/{id}?append_to_response=credits"))?;
    for (field, path, size) in [("poster_path", art, "w500"), ("backdrop_path", bg, "w1280")] {
        if !path.exists()
            && let Some(p) = detail[field].as_str()
            && let Some(bytes) = fetch(&format!("https://image.tmdb.org/t/p/{size}{p}"))
        {
            fs::write(path, bytes).ok()?;
        }
    }
    if strval(&m["overview"]).is_empty() {
        m["overview"] = detail["overview"].clone()
    }
    if strval(&m["genre"]).is_empty() {
        m["genre"] = json!(
            detail["genres"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|g| strval(&g["name"]))
                .collect::<Vec<_>>()
                .join(" / ")
        )
    }
    if m["cast"].as_array().is_none_or(Vec::is_empty) {
        m["cast"] = json!(
            detail["credits"]["cast"]
                .as_array()
                .into_iter()
                .flatten()
                .take(15)
                .map(|x| &x["name"])
                .collect::<Vec<_>>()
        )
    }
    if let Some(crew) = detail["credits"]["crew"].as_array() {
        m["director"] = json!(
            crew.iter()
                .filter(|x| matches!(strval(&x["job"]), "Director" | "Producer"))
                .take(4)
                .map(|x| strval(&x["name"]))
                .collect::<Vec<_>>()
                .join(" / ")
        )
    }
    Some(())
}
