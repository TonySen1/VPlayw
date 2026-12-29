use super::*;

#[derive(Debug)]
pub struct Candidate {
    pub file: PathBuf,
    pub kind: &'static str,
    rank: usize,
}
pub(super) fn bg_rank(base: &str, stem: &str) -> Option<usize> {
    [
        "backdrop",
        "fanart",
        &format!("{stem}-backdrop"),
        &format!("{stem}-fanart"),
        "landscape",
    ]
    .iter()
    .position(|x| *x == base)
}
fn classify(
    base: &str,
    stem: &str,
    season: i64,
    level: usize,
    metadata: bool,
) -> Option<(&'static str, usize)> {
    if [
        "logo",
        "clearlogo",
        "clearart",
        "disc",
        "banner",
        "character",
    ]
    .iter()
    .any(|x| {
        base == *x
            || base.ends_with(&format!("-{x}"))
            || base.starts_with(&format!("{x}-"))
            || base.starts_with(&format!("{x}."))
    }) {
        return None;
    }
    if metadata {
        return Some(if base == stem {
            ("other", 80 + level)
        } else {
            ("other", 100)
        });
    }
    if let Some(i) = bg_rank(base, stem) {
        return Some(("bg", level * 10 + i));
    }
    if let Some(i) = [
        "poster",
        "folder",
        "cover",
        &format!("season{season:02}-poster"),
        &format!("{stem}-poster"),
        stem,
    ]
    .iter()
    .position(|x| *x == base)
    {
        return Some(("poster", i * 2 + level));
    }
    if base == format!("{stem}-thumb") {
        return Some(("other", 70 + level));
    }
    if base.ends_with("-thumb") {
        return Some(("other", 90 + level));
    }
    Some(("other", 100))
}
#[derive(Default)]
pub(super) struct DirectoryIndex {
    pub(super) files: Vec<PathBuf>,
    pub(super) dirs: Vec<PathBuf>,
    metadata_dirs: Vec<PathBuf>,
    subtitle_dirs: Vec<PathBuf>,
    by_stem: HashMap<String, Vec<usize>>,
    subtitles: Vec<usize>,
    pub(super) videos: usize,
}
impl DirectoryIndex {
    fn load(dir: &Path) -> std::io::Result<Self> {
        let mut index = Self::default();
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            if ignored(&entry.file_name()) {
                continue;
            }
            let t = entry.file_type()?;
            if t.is_dir() {
                let child = entry.path();
                if entry.file_name().eq_ignore_ascii_case("metadata") {
                    index.metadata_dirs.push(child.clone());
                } else if subtitle_dir(&child) {
                    index.subtitle_dirs.push(child.clone());
                }
                index.dirs.push(child);
            }
            if t.is_file() {
                index.files.push(entry.path());
            }
        }
        index.files.sort();
        for (i, file) in index.files.iter().enumerate() {
            let stem = file
                .file_stem()
                .unwrap_or_default()
                .to_string_lossy()
                .to_lowercase();
            if matches_kind(file, "movie") {
                index.videos += 1;
            }
            if subtitle_ext(&extension(file)) {
                index.subtitles.push(i);
                for (end, _) in stem.match_indices('.') {
                    index
                        .by_stem
                        .entry(stem[..end].to_owned())
                        .or_default()
                        .push(i);
                }
            }
            index.by_stem.entry(stem).or_default().push(i);
        }
        Ok(index)
    }
}
#[derive(Default)]
pub(super) struct Sidecars {
    cache: HashMap<PathBuf, Arc<DirectoryIndex>>,
}
impl Sidecars {
    pub(super) fn directory(&mut self, dir: &Path) -> Result<Arc<DirectoryIndex>> {
        if let Some(index) = self.cache.get(dir) {
            return Ok(index.clone());
        }
        let index = Arc::new(DirectoryIndex::load(dir)?);
        self.cache.insert(dir.into(), index.clone());
        Ok(index)
    }
    pub(super) fn find(
        &mut self,
        p: &Path,
        roots: &[String],
        tv: bool,
        include_other: bool,
    ) -> Result<(Vec<PathBuf>, Vec<Candidate>)> {
        let raw = p.file_stem().unwrap().to_string_lossy();
        let stem = raw.to_lowercase();
        let mut info = parse(&raw);
        if tv {
            series(p, &mut info)
        }
        let season = num(&info["season"]).max(1);
        let mut aux = vec![];
        let mut images = vec![];
        let dir = p.parent().unwrap();
        let root = roots
            .iter()
            .map(Path::new)
            .filter(|r| dir.starts_with(r))
            .max_by_key(|r| r.components().count())
            .ok_or_else(denied)?;
        let mut keys = vec![stem.clone(), format!("season{season:02}-poster")];
        keys.extend(
            ["-poster", "-backdrop", "-fanart", "-thumb"].map(|suffix| format!("{stem}{suffix}")),
        );
        keys.extend(
            [
                "tvshow",
                "movie",
                "poster",
                "folder",
                "cover",
                "backdrop",
                "fanart",
                "landscape",
            ]
            .map(str::to_owned),
        );
        keys.sort();
        keys.dedup();
        let mut files = Vec::new();
        for (depth, folder) in dir.ancestors().take(2).enumerate() {
            if !folder.starts_with(root) {
                break;
            }
            let index = self.directory(folder)?;
            let mut sources = vec![(index.clone(), false, false)];
            for child in &index.metadata_dirs {
                sources.push((self.directory(child)?, true, false));
            }
            if depth == 0 {
                for child in &index.subtitle_dirs {
                    sources.push((self.directory(child)?, false, true));
                }
            }
            for (source, meta, subs) in sources {
                let mut add = |i: usize| {
                    let path = &source.files[i];
                    if !subs || subtitle_ext(&extension(path)) {
                        files.push((path.clone(), depth, meta));
                    }
                };
                if include_other {
                    (0..source.files.len()).for_each(add);
                } else {
                    for key in &keys {
                        if let Some(indices) = source.by_stem.get(key) {
                            indices.iter().copied().for_each(&mut add);
                        }
                    }
                }
            }
        }
        files.sort();
        files.dedup();
        for (path, depth, meta) in &files {
            if path == p {
                continue;
            }
            let ext = extension(path);
            let base = path
                .file_stem()
                .unwrap_or_default()
                .to_string_lossy()
                .to_lowercase();
            if !meta
                && *depth == 0
                && subtitle_ext(&ext)
                && (base == stem || base.starts_with(&format!("{stem}.")))
            {
                aux.push((0, path.clone()))
            }
            if !meta && ext == "nfo" {
                if *depth == 0 && base == stem {
                    aux.push((0, path.clone()))
                } else if base == "tvshow" && tv || base == "movie" && *depth == 0 {
                    aux.push((1 + depth, path.clone()))
                }
            }
            if matches!(ext.as_str(), "jpg" | "jpeg" | "png" | "webp")
                && let Some((kind, rank)) = classify(&base, &stem, season, *depth, *meta)
                && (include_other || rank < 90)
                && safe_file(path, roots).is_ok()
            {
                images.push(Candidate {
                    file: path.clone(),
                    kind,
                    rank,
                })
            }
        }
        images.sort_by_key(|x| (x.rank, x.kind));
        aux.sort_by_key(|x| x.0);
        Ok((aux.into_iter().map(|x| x.1).collect(), images))
    }
    pub(super) fn movie_subtitles(&mut self, dir: &Path) -> Result<Vec<PathBuf>> {
        let index = self.directory(dir)?;
        let mut files = vec![];
        for source in std::iter::once(dir).chain(index.subtitle_dirs.iter().map(PathBuf::as_path)) {
            let sub = self.directory(source)?;
            files.extend(sub.subtitles.iter().map(|&i| sub.files[i].clone()));
        }
        files.sort();
        Ok(files)
    }
}
pub fn candidates(c: &Connection, id: i64, p: &Path) -> Result<Vec<Candidate>> {
    let (roots, kind): (String, String) = c.query_row(
        "SELECT roots,kind FROM libs JOIN media ON lib=libs.id WHERE media.id=? AND path=?",
        params![id, p.to_string_lossy()],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let roots: Vec<String> = serde_json::from_str(&roots)?;
    Ok(Sidecars::default().find(p, &roots, kind == "tv", true)?.1)
}
pub(super) fn subtitle_ext(ext: &str) -> bool {
    matches!(ext, "srt" | "ass" | "ssa" | "vtt" | "smi" | "sami")
}
fn subtitle_dir(path: &Path) -> bool {
    path.file_name().is_some_and(|name| {
        ["subs", "subtitles"]
            .iter()
            .any(|n| name.eq_ignore_ascii_case(n))
    })
}
#[test]
fn local_art_order() {
    let rank = |x| classify(x, "sample", 1, 0, false).unwrap().1;
    assert!(rank("poster") < rank("folder") && rank("folder") < rank("sample-thumb"));
    assert!(rank("folder") < classify("sample", "sample", 1, 0, true).unwrap().1);
    assert!(rank("backdrop") < rank("fanart") && rank("fanart") < rank("landscape"));
    assert!(rank("season01-poster") < rank("season02-poster"));
    for name in [
        "logo",
        "disc",
        "sample-banner",
        "clearlogo",
        "clearart",
        "character",
    ] {
        assert!(classify(name, "sample", 1, 0, false).is_none())
    }
}

#[test]
fn skip_system_entries() -> std::io::Result<()> {
    let dir = std::env::temp_dir().join(uid());
    fs::create_dir_all(dir.join("Movies"))?;
    for name in [
        "@eaDir",
        "#recycle",
        ".Recycle.Bin",
        ".Trash",
        ".Trash-1000",
    ] {
        fs::create_dir(dir.join(name))?;
        assert!(ignored_path(&dir.join(name).join("film.mp4")));
    }
    fs::write(dir.join(".DS_Store"), [])?;
    fs::write(dir.join("film.mp4"), [])?;
    let index = DirectoryIndex::load(&dir)?;
    fs::remove_dir_all(&dir)?;
    assert_eq!(index.dirs, [dir.join("Movies")]);
    assert_eq!(index.files, [dir.join("film.mp4")]);
    Ok(())
}
