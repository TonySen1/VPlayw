export type Kind = "movie" | "tv" | "music" | "photo";
export const kinds: Record<Kind, string> = {
  movie: "电影",
  tv: "剧集",
  music: "音乐",
  photo: "照片",
};
export type Media = {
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
export function subtitleText(raw: string) {
  const text = raw
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .trim();
  if (/^WEBVTT(?:\s|$)/.test(text)) return text;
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
