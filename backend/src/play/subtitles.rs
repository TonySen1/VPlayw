use super::*;

pub(super) fn sami_vtt(bytes: &[u8]) -> Result<Vec<u8>> {
    use encoding_rs::{Encoding, GB18030, UTF_16BE, UTF_16LE};
    use regex::Regex;
    use std::fmt::Write;
    let prefix = bytes[..bytes.len().min(128)].as_chunks::<2>().0;
    let raw = if let Some((encoding, skip)) = Encoding::for_bom(bytes) {
        encoding.decode_without_bom_handling(&bytes[skip..]).0
    } else if prefix.contains(b"<\0") {
        UTF_16LE.decode_without_bom_handling(bytes).0
    } else if prefix.contains(b"\0<") {
        UTF_16BE.decode_without_bom_handling(bytes).0
    } else {
        std::str::from_utf8(bytes)
            .map(std::borrow::Cow::Borrowed)
            .unwrap_or_else(|_| GB18030.decode(bytes).0)
    };
    fn time(ms: u64) -> String {
        format!(
            "{:02}:{:02}:{:02}.{:03}",
            ms / 3600000,
            ms / 60000 % 60,
            ms / 1000 % 60,
            ms % 1000
        )
    }
    let sync = Regex::new(r#"(?i)<sync\b[^<>]*?\bstart\s*=\s*["']?([0-9]{1,12})[^<>]*>"#).unwrap();
    let breaks = Regex::new(r"(?i)<(?:br|p)\b[^<>]*>").unwrap();
    let tags = Regex::new(r"<[^<>]*>").unwrap();
    let spaces = Regex::new(r"(?i)&(?:nbsp|#160|#xa0);?").unwrap();
    let mut points = sync
        .captures_iter(&raw)
        .map(|c| (c[1].parse::<u64>().unwrap(), c.get(0).unwrap()))
        .peekable();
    let mut out = String::from("WEBVTT\n\n");
    while let Some((start, tag)) = points.next() {
        let (end, until) = points
            .peek()
            .map_or((start + 3000, raw.len()), |(ms, next)| (*ms, next.start()));
        let body = breaks.replace_all(&raw[tag.end()..until], "\n");
        let body = tags.replace_all(&body, "");
        let body = spaces.replace_all(&body, " ");
        let cue = body
            .lines()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("\n");
        if !cue.is_empty() && end > start {
            writeln!(
                out,
                "{} --> {}\n{}\n",
                time(start),
                time(end),
                cue.replace("-->", "--&gt;")
            )
            .unwrap();
        }
    }
    if out == "WEBVTT\n\n" {
        return Err(bad("未找到有效字幕时间轴"));
    }
    Ok(out.into_bytes())
}
#[test]
fn sami_encodings() {
    let raw = "<SAMI><SYNC Start='500'><P><font>中文<BR>字幕<sync start=2100><p>&nbsp;</SAMI>";
    let expected = "WEBVTT\n\n00:00:00.500 --> 00:00:02.100\n中文\n字幕\n\n";
    let utf16: Vec<_> = "\u{feff}"
        .encode_utf16()
        .chain(raw.encode_utf16())
        .flat_map(u16::to_le_bytes)
        .collect();
    for bytes in [raw.as_bytes(), &encoding_rs::GBK.encode(raw).0, &utf16] {
        assert_eq!(sami_vtt(bytes).unwrap(), expected.as_bytes());
    }
    assert!(sami_vtt(b"<sync start=0>&nbsp;").is_err());
}
