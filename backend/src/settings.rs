use super::*;
use serde::{Deserialize, Serialize};
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    pub name: String,
    pub language: String,
    #[serde(default = "preview_default")]
    pub trickplay: bool,
    pub watch: bool,
    pub interval: u64,
    pub default_age: i64,
    pub quality: String,
    pub hardware: String,
    pub max_transcodes: usize,
    pub preset: String,
    pub timeout: u64,
    pub days: i64,
}
fn preview_default() -> bool {
    true
}
impl Settings {
    pub fn read(c: &Connection) -> Result<Self> {
        let raw = setting(c, "options")?;
        if !raw.is_empty() {
            return Ok(serde_json::from_str(&raw)?);
        }
        let hardware = std::env::var("HWACCEL")
            .ok()
            .filter(|v| matches!(v.as_str(), "nvenc" | "qsv" | "vaapi"))
            .unwrap_or("software".into());
        Ok(Self {
            name: "VPlayw".into(),
            language: "zh-CN".into(),
            watch: true,
            trickplay: true,
            interval: setting(c, "interval")?.parse().unwrap_or(30),
            default_age: 18,
            quality: "original".into(),
            hardware,
            max_transcodes: 4,
            preset: "veryfast".into(),
            timeout: 45,
            days: 7,
        })
    }
    pub fn validate(&self) -> Result<()> {
        if self.name.trim().is_empty()
            || self.name.len() > 96
            || !matches!(self.language.as_str(), "zh-CN" | "en-US")
            || !matches!(self.default_age, 0 | 8 | 12 | 16 | 18)
            || !matches!(
                self.quality.as_str(),
                "original" | "1440p" | "1080p" | "720p" | "480p"
            )
            || !matches!(
                self.hardware.as_str(),
                "software" | "vaapi" | "nvenc" | "qsv"
            )
            || !matches!(self.preset.as_str(), "ultrafast" | "veryfast" | "fast")
            || !(1..=1440).contains(&self.interval)
            || !(1..=24).contains(&self.max_transcodes)
            || !(10..=86400).contains(&self.timeout)
            || !(1..=365).contains(&self.days)
        {
            return Err(bad("设置值超出范围"));
        }
        Ok(())
    }
    /// Returns whether the filesystem watcher needs to be reconfigured.
    pub fn update(c: &mut Connection, patch: &V) -> Result<bool> {
        let tx = c.transaction()?;
        let old = Self::read(&tx)?;
        let mut next = json!(old);
        for (k, v) in patch.as_object().ok_or_else(|| bad("无效设置"))? {
            if k != "tmdb" {
                next[k] = v.clone()
            }
        }
        let value: Self = serde_json::from_value(next.clone()).map_err(|_| bad("设置格式错误"))?;
        value.validate()?;
        let mut rebuild = old.language != value.language;
        if let Some(key) = patch["tmdb"].as_str() {
            if !key.bytes().all(|b| b.is_ascii_alphanumeric()) {
                return Err(bad("请使用 TMDB v3 API Key"));
            }
            rebuild |= key != setting(&tx, "tmdb")?;
            tx.execute("REPLACE INTO settings VALUES('tmdb',?)", [key])?;
        }
        if rebuild {
            tx.execute("REPLACE INTO settings VALUES('revision',?)", [uid()])?;
        }
        tx.execute(
            "REPLACE INTO settings VALUES('options',?)",
            [next.to_string()],
        )?;
        tx.execute(
            "REPLACE INTO settings VALUES('interval',?)",
            [value.interval],
        )?;
        tx.commit()?;
        Ok(old.watch != value.watch)
    }
}
#[test]
fn settings_round_trip() -> Result<()> {
    let mut c = Connection::open_in_memory()?;
    init(&c)?;
    assert_eq!(Settings::read(&c)?.language, "zh-CN");
    assert!(Settings::update(
        &mut c,
        &json!({"watch":false,"defaultAge":8,"preset":"fast","quality":"1440p"}),
    )?);
    assert!(!Settings::update(&mut c, &json!({"watch":false}))?);
    assert!(Settings::update(&mut c, &json!({"days":0})).is_err());
    let s = Settings::read(&c)?;
    assert_eq!(s.default_age, 8);
    assert_eq!(s.quality, "1440p");
    assert!(!s.watch);
    assert_eq!(s.days, 7);
    Ok(())
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PlexSettings {
    pub enabled: bool,
    pub include_video: bool,
    pub token: String,
}

impl PlexSettings {
    pub fn read(c: &Connection) -> Result<Self> {
        let raw = setting(c, "plex")?;
        if raw.is_empty() {
            Ok(Self::default())
        } else {
            Ok(serde_json::from_str(&raw)?)
        }
    }
}

pub fn plex_settings(c: &mut Connection, patch: &V) -> Result<V> {
    if patch["rotate"] != true
        && !patch["enabled"].is_boolean()
        && !patch["includeVideo"].is_boolean()
    {
        return Ok(json!(PlexSettings::read(c)?));
    }
    let tx = c.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let mut config = PlexSettings::read(&tx)?;
    if let Some(enabled) = patch["enabled"].as_bool() {
        config.enabled = enabled;
    }
    if let Some(include) = patch["includeVideo"].as_bool() {
        config.include_video = include;
    }
    if patch["rotate"] == true {
        config.token = format!("{}{}", uid(), uid());
    }
    if config.enabled && config.token.is_empty() {
        return Err(bad("请先生成只读 Token"));
    }
    let value = json!(config);
    tx.execute(
        "REPLACE INTO settings(k,v) VALUES('plex',?)",
        [value.to_string()],
    )?;
    tx.commit()?;
    Ok(value)
}
