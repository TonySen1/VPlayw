import type { Media } from "../model.ts";

export function decodeSubtitle(bytes: Uint8Array) {
  const [a, b] = bytes;
  if (a === 255 && b === 254) return new TextDecoder("utf-16le").decode(bytes);
  if (a === 254 && b === 255) return new TextDecoder("utf-16be").decode(bytes);
  for (let i = 0; i < Math.min(128, bytes.length - 1); i += 2) {
    if (bytes[i] === 60 && bytes[i + 1] === 0)
      return new TextDecoder("utf-16le").decode(bytes);
    if (bytes[i] === 0 && bytes[i + 1] === 60)
      return new TextDecoder("utf-16be").decode(bytes);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("gb18030").decode(bytes);
  }
}

function samiText(text: string) {
  const points = Array.from(
    text.matchAll(/<sync\b[^<>]*?\bstart\s*=\s*["']?([0-9]{1,12})[^<>]*>/gi),
  );
  const time = (ms: number) =>
    [
      Math.floor(ms / 3600000),
      Math.floor(ms / 60000) % 60,
      Math.floor(ms / 1000) % 60,
    ]
      .map((n) => String(n).padStart(2, "0"))
      .join(":") +
    "." +
    String(ms % 1000).padStart(3, "0");
  const cues: string[] = [];
  points.forEach((point, i) => {
    const start = Number(point[1]);
    const next = points[i + 1];
    const end = next ? Number(next[1]) : start + 3000;
    const body = text
      .slice(point.index! + point[0].length, next?.index)
      .replace(/<(?:br|p)\b[^<>]*>/gi, "\n")
      .replace(/<[^<>]*>/g, "")
      .replace(/&(?:nbsp|#160|#xa0);?/gi, " ")
      .replaceAll("-->", "--&gt;")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .join("\n");
    if (body && end > start)
      cues.push(time(start) + " --> " + time(end) + "\n" + body);
  });
  if (!cues.length) throw new Error("未找到有效字幕时间轴");
  return "WEBVTT\n\n" + cues.join("\n\n") + "\n\n";
}

export function subtitleText(raw: string) {
  const text = raw
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .trim();
  if (/^WEBVTT(?:\s|$)/.test(text)) return text;
  if (/<sync\b/i.test(text)) return samiText(text);
  let matched = false;
  const converted = text.replace(
    /^\s*(\d{1,2}:\d\d:\d\d)[,.](\d{3})\s*-->\s*(\d{1,2}:\d\d:\d\d)[,.](\d{3})/gm,
    (line, start, ms, end, last) => {
      matched = true;
      return line.replace(
        line.trimStart(),
        start.padStart(8, "0") +
          "." +
          ms +
          " --> " +
          end.padStart(8, "0") +
          "." +
          last,
      );
    },
  );
  if (!matched) throw new Error("未找到有效字幕时间轴");
  return "WEBVTT\n\n" + converted + "\n";
}
export function preferredSubtitle(subs: Media["subs"], language: string) {
  const match = /^(zh|chi|zho)(-|$)/i.test(language)
    ? /中文|汉语|简体|繁体|簡體|繁體|国语|双语|中字|(?:^|[^a-z])(?:zh|zho|chi|chs|cht|chinese|cmn|hans|hant|zhcn|zhhans|zhtw|chseng|chteng|zheng)(?![a-z])/i
    : /^(en|eng)(-|$)/i.test(language)
      ? /英语|英文|(?:^|[^a-z])(?:en|eng|english|chseng|chteng|zheng)(?![a-z])/i
      : null;
  if (!match) return -1;
  const matches = (x: Media["subs"][number]) =>
    !x.bitmap &&
    match.test(x.label.normalize("NFKC").replace(/([a-z])([A-Z])/g, "$1 $2"));
  const ext = subs.findIndex((x) => x.external && matches(x));
  return ext >= 0 ? ext : subs.findIndex(matches);
}
type SubtitleChoice = {
  id: number;
  series?: string;
  track: "off" | Media["subs"][number];
};

function seriesKey(m: Media) {
  const show = m.show?.trim();
  return m.kind === "tv" && show ? m.lib + ":" + show : undefined;
}

// Newest first. The latest selection in a series also serves as its default.
function subtitleHistory(): SubtitleChoice[] {
  try {
    const data = JSON.parse(localStorage.getItem("vp.subs") || "[]");
    if (Array.isArray(data))
      return data
        .slice(0, 200)
        .filter(
          (entry) =>
            Number.isInteger(entry?.id) &&
            (entry.track === "off" || typeof entry.track?.label === "string"),
        );
  } catch {
    // Storage can be disabled or contain malformed JSON.
  }
  return [];
}

export function rememberSubtitle(m: Media, index: number) {
  const track = m.subs[index];
  if (index !== -1 && !track) return;
  const choice: SubtitleChoice = {
    id: m.id,
    series: seriesKey(m),
    track:
      index === -1
        ? "off"
        : {
            label: track.label,
            external: track.external,
            bitmap: track.bitmap,
            sub_index: track.sub_index,
          },
  };
  const history = subtitleHistory().filter((entry) => entry.id !== m.id);
  try {
    localStorage.setItem(
      "vp.subs",
      JSON.stringify([choice, ...history].slice(0, 200)),
    );
  } catch {
    // Quota and privacy restrictions must not interrupt playback.
  }
}

function episodeLabel(label: string) {
  return label
    .normalize("NFKC")
    .toLowerCase()
    .replace(/s\d+e\d+|第\s*\d+\s*集|\d+/g, "#")
    .replace(/\.(srt|smi|sami|vtt|ass|ssa)$/, "");
}

export function restoredSubtitle(m: Media, language: string) {
  const history = subtitleHistory();
  const series = seriesKey(m);
  const saved =
    history.find((entry) => entry.id === m.id) ??
    (series ? history.find((entry) => entry.series === series) : undefined);
  const track = saved?.track;
  if (track === "off") return -1;
  if (track) {
    const candidates = m.subs.filter(
      (s) => !!s.external === !!track.external && !!s.bitmap === !!track.bitmap,
    );
    const same = candidates.filter((s) => s.label === track.label);
    const exact = same.find((s) => s.sub_index === track.sub_index) ?? same[0];
    if (exact) return m.subs.indexOf(exact);
    if (track.external && saved.id !== m.id) {
      const label = episodeLabel(track.label);
      const related = candidates.find((s) => episodeLabel(s.label) === label);
      if (related) return m.subs.indexOf(related);
      // Episode titles can change the whole filename. Match the saved language
      // before considering an unlabelled, single external track.
      const lang = ["zh", "en"].find(
        (code) => preferredSubtitle([track], code) === 0,
      );
      if (lang) {
        const match = preferredSubtitle(candidates, lang);
        if (match >= 0) return m.subs.indexOf(candidates[match]);
      } else if (candidates.length === 1) {
        return m.subs.indexOf(candidates[0]);
      }
    }
  }
  return preferredSubtitle(m.subs, language);
}
