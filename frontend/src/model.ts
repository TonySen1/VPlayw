export type Kind = "movie" | "tv" | "music" | "photo";
export const kinds: Record<Kind, string> = {
  movie: "电影",
  tv: "剧集",
  music: "音乐",
  photo: "照片",
};
export type Chapter = { start: number; end: number; title: string };

export function chapterAt(chapters: Chapter[], time: number) {
  for (let i = chapters.length - 1; i >= 0; i--) {
    const { start, end } = chapters[i];
    if (time >= start) return end <= start || time < end ? i : -1;
  }
  return -1;
}

export type Media = {
  chapters?: Chapter[];
  members?: number[];
  total?: number;
  unseen?: number;
  id: number;
  lib: number;
  kind: Kind;
  title: string;
  show?: string;
  season: number;
  episode: number;
  year: string;
  genre?: string;
  overview?: string;
  cast?: string[];
  director?: string;
  duration: number;
  path?: string;
  bitrate: number;
  audio: { codec?: string; label: string }[];
  subs: {
    label: string;
    external?: boolean;
    bitmap?: boolean;
    sub_index?: number;
  }[];
  width: number;
  height: number;
  ext: string;
  codec: string;
  videoProfile?: string;
  pix_fmt?: string;
  color_transfer?: string;
  hdr?: boolean;
  age: number;
  pos: number;
  watched: number;
  updated: number;
  album?: string;
  track?: string;
  artist?: string;
  art: string;
  customCover?: string;
  customBg?: string;
  sortTitle?: string;
  originalTitle?: string;
  tags?: string[];
  locked?: string[];
};
export type Lib = { id: number; name: string; kind: Kind; roots: string[] };
export type Group = {
  id: number;
  name: string;
  kind: "playlist" | "collection";
  items: number[];
};
export type User = {
  avatar: string;
  id: number;
  admin: boolean;
  name: string;
  age: number;
};
export type Data = {
  totals?: number[];
  recent?: Media[];
  version: string;
  expires: number;
  settings: {
    name: string;
    watch: boolean;
    trickplay: boolean;
    language: string;
    interval: number;
    defaultAge: number;
    quality: string;
    hardware: string;
    maxTranscodes: number;
    timeout: number;
    preset: string;
    days: number;
  };
  user: User;
  users: User[];
  libs: Lib[];
  lists: Group[];
  items: Media[];
  scan?: {
    running: boolean;
    finished?: number;
    warnings: string[];
    count: number;
  };
  tmdb: boolean;
  interval: string;
};
type Artwork = Pick<Media, "id" | "art" | "customCover" | "customBg">;
export type Session = Artwork & {
  sid: string;
  user: string;
  mode: string;
  encoder?: string;
  fallback?: boolean;
  bitrate: number;
  title: string;
  device: string;
  pos: number;
  duration: number;
};
export async function api<T = unknown>(
  op: string,
  data: unknown = {},
  keepalive = false,
  signal?: AbortSignal,
): Promise<T> {
  const res = await fetch("/api/" + op, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
    keepalive,
    signal,
  });
  if (res.status === 401) window.dispatchEvent(new Event("locked"));
  if (!res.ok)
    throw Error((await res.json().catch(() => null))?.error || "请求失败");
  return res.json();
}
export const clock = (s: number) =>
  [Math.floor(s / 3600), Math.floor((s % 3600) / 60), Math.floor(s % 60)]
    .slice(s >= 3600 ? 0 : 1)
    .map((n) => String(n || 0).padStart(2, "0"))
    .join(":");
export const chapterTime = (seconds: number) =>
  clock(seconds).replace(/^0/, "");
export function parseFrameTime(raw: string, duration = 0): number | null {
  const text = raw.trim().replace(/：/g, ":");
  if (!text) return null;
  let seconds = NaN;
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    seconds = Number(text);
  } else if (/^\d+(?::\d{1,2}){1,2}(?:\.\d+)?$/.test(text)) {
    const parts = text.split(":");
    const sec = Number(parts.pop());
    if (sec >= 60) return null;
    if (parts.length === 1) {
      seconds = Number(parts[0]) * 60 + sec;
    } else {
      const min = Number(parts[1]);
      if (min >= 60) return null;
      seconds = Number(parts[0]) * 3600 + min * 60 + sec;
    }
  }
  if (!Number.isFinite(seconds) || seconds < 0 || seconds >= 864000)
    return null;
  if (Number.isFinite(duration) && duration > 0) {
    const limit = duration > 1 ? Math.max(0, duration - 0.5) : duration;
    seconds = Math.min(seconds, limit);
  }
  return Math.round(seconds * 10) / 10;
}
export function randomFrameTime(duration: number, current?: number): number {
  if (!Number.isFinite(duration) || duration <= 2) return 0;
  const min = Math.floor(duration * 0.08);
  const max = Math.max(min, Math.floor(duration * 0.88));
  if (max <= min) return min;
  for (let i = 0; i < 6; i++) {
    const pick = min + Math.floor(Math.random() * (max - min + 1));
    if (current === undefined || Math.abs(pick - current) >= 3 || max - min < 6)
      return pick;
  }
  return min + Math.floor((max - min) / 2);
}
export const code = (m: Media) =>
  m.kind === "tv"
    ? "S" +
      String(m.season).padStart(2, "0") +
      "E" +
      String(m.episode).padStart(2, "0")
    : "";
export const cover = (m: Artwork, bg = false) =>
  "/asset/" +
  m.id +
  (bg ? "/bg" : "/cover") +
  "?v=" +
  ((bg ? m.customBg : m.customCover) || m.art);
export const episodes = (items: Media[], m: Media) =>
  items
    .filter((x) => x.kind === "tv" && x.show === m.show && x.lib === m.lib)
    .sort((a, b) => a.season - b.season || a.episode - b.episode);
export function resumeEpisode(group: Media[]) {
  const sorted = [...group].sort(
    (a, b) => a.season - b.season || a.episode - b.episode,
  );
  const recent = [...sorted].sort((a, b) => b.updated - a.updated);
  const playing = recent.find((x) => x.pos > 0 && !x.watched);
  const last = recent.find((x) => x.watched);
  const next = last && sorted[sorted.indexOf(last) + 1];
  return (
    playing ||
    (next && !next.watched ? next : undefined) ||
    sorted.find((x) => !x.watched) ||
    sorted[0]
  );
}
export const resumable = (m: Media) => m.pos >= 5 && !m.watched;
export function hevcCodec(m: Pick<Media, "videoProfile" | "pix_fmt" | "hdr">) {
  return /main\s*10/i.test(m.videoProfile ?? "") ||
    /10(?:le|be)$/.test(m.pix_fmt ?? "") ||
    m.hdr
    ? "hvc1.2.4.L153.B0"
    : "hvc1.1.6.L153.B0";
}

export const streamQualities = ["original", "1440p", "1080p", "720p", "480p"];

export function hdrDisplaySupported(
  match: (query: string) => { matches: boolean } = (query) =>
    window.matchMedia(query),
) {
  try {
    return match("(dynamic-range: high)").matches === true;
  } catch {
    return false;
  }
}

export function playerQualities(quality: string, compatible: boolean) {
  return quality === "direct" || compatible
    ? ["direct", ...streamQualities]
    : streamQualities;
}

export function initialQuality(
  m: Media,
  preferred: string,
  fallback: string,
  sub: number,
) {
  if (m.kind === "music" || m.kind === "photo") return "direct";
  if (preferred !== "auto" && preferred !== "direct") return preferred;
  if (!canDirect(m)) return fallback;
  return m.subs[sub]?.bitmap ? "original" : "direct";
}

export function canDirect(
  m: Media,
  hdrDisplay = hdrDisplaySupported,
  supports = (mime: string) =>
    !!document.createElement("video").canPlayType(mime),
) {
  if (m.kind === "music" || m.kind === "photo") return true;
  if (m.hdr && !hdrDisplay()) return false;
  if (!["mp4", "m4v", "webm"].includes(m.ext)) return false;
  const mime = m.ext === "webm" ? "video/webm" : "video/mp4";
  const codecs: Record<string, string> = {
    h264: "avc1.42E01E",
    hevc: hevcCodec(m),
    h265: hevcCodec(m),
    vp8: "vp8",
    vp9: "vp9",
    av1: "av01.0.05M.08",
    aac: "mp4a.40.2",
    mp3: "mp3",
    opus: "opus",
    vorbis: "vorbis",
  };
  const tracks = [
    m.codec,
    ...m.audio.slice(0, 1).map((a) => a.codec || ""),
  ].map((c) => codecs[c]);
  return (
    tracks.every(Boolean) &&
    supports(mime + '; codecs="' + tracks.join(", ") + '"')
  );
}

export async function hevcSupported(m: Media) {
  const codec = hevcCodec(m);
  const contentType = 'video/mp4; codecs="' + codec + '"';
  try {
    if (!globalThis.MediaSource?.isTypeSupported(contentType)) return false;
    const info = await navigator.mediaCapabilities.decodingInfo({
      type: "media-source",
      video: {
        contentType,
        ...(m.hdr && {
          colorGamut: "rec2020" as const,
          transferFunction:
            m.color_transfer === "arib-std-b67"
              ? ("hlg" as const)
              : ("pq" as const),
        }),
        width: m.width || 1920,
        height: m.height || 1080,
        bitrate: m.bitrate || 9000000,
        framerate: 30,
      },
    });
    return info.supported && info.powerEfficient;
  } catch {
    return false;
  }
}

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
export function deviceName(ua: string) {
  const ios = /iPhone|iPad|iPod|Macintosh.*Mobile/i.test(ua);
  const os = ios
    ? "iOS"
    : /Android/i.test(ua)
      ? "Android"
      : /Windows/i.test(ua)
        ? "Windows"
        : /Mac OS|Macintosh/i.test(ua)
          ? "macOS"
          : /Linux/i.test(ua)
            ? "Linux"
            : "";
  const app = /Edg(e|A|iOS)?\//i.test(ua)
    ? "Edge"
    : /Firefox|FxiOS/i.test(ua)
      ? "Firefox"
      : /Chrome|CriOS/i.test(ua)
        ? "Chrome"
        : /Safari/i.test(ua)
          ? ios
            ? "Mobile Safari"
            : "Safari"
          : "其他客户端";
  return [app, os].filter(Boolean).join(" · ");
}
export function remaining(seconds: number) {
  const min = Math.max(1, Math.ceil(seconds / 60));
  return (
    "还剩 " +
    (min >= 60 ? Math.floor(min / 60) + (min % 60 ? " 小时 " : " 小时") : "") +
    (min % 60 ? (min % 60) + " 分" : "")
  );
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

export function home(items: Media[]) {
  const recent = [...items].sort((a, b) => b.updated - a.updated);
  const seen = new Set<string>(),
    deck: Media[] = [];
  for (const x of recent) {
    const key = x.lib + ":" + x.show;
    if (!x.watched || x.kind !== "tv" || seen.has(key)) continue;
    seen.add(key);
    const next = episodes(items, x).find(
      (y) =>
        (y.season > x.season ||
          (y.season === x.season && y.episode > x.episode)) &&
        !y.watched,
    );
    if (next && !resumable(next)) deck.push(next);
  }
  return [recent.filter(resumable), deck, items.slice(0, 30)];
}
export const defaults = {
  remember: false,
  time: "24",
  quality: "auto",
  fallback: true,
  speed: 1,
  volume: 80,
  muted: false,
  autoplay: true,
  subsize: "中",
  subtitleLanguage: "off",
  density: "标准",
  collapsed: false,
};
export type Prefs = typeof defaults;
function normalizePreferences(value: Partial<Prefs>): Prefs {
  const prefs = { ...defaults, ...value };
  if (!["auto", "direct", ...streamQualities].includes(prefs.quality))
    prefs.quality = defaults.quality;
  prefs.volume = Number.isFinite(prefs.volume)
    ? Math.max(0, Math.min(100, Math.round(prefs.volume)))
    : defaults.volume;
  prefs.muted = prefs.muted === true;
  return prefs;
}
export function savePreferences(value: Prefs): Prefs {
  const next = normalizePreferences(value);
  try {
    localStorage.setItem("vp.web", JSON.stringify(next));
  } catch {
    // Keep playback controls usable when browser storage is unavailable.
  }
  return next;
}
export function preferences(): Prefs {
  try {
    return normalizePreferences(
      JSON.parse(localStorage.getItem("vp.web") || "{}"),
    );
  } catch {
    return defaults;
  }
}
export type Save = (
  op: string,
  payload?: unknown,
  stay?: boolean,
) => Promise<void>;
