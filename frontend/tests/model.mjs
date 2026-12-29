import {
  hevcCodec,
  hdrDisplaySupported,
  playerQualities,
  initialQuality,
  canDirect,
  hevcSupported,
} from "../src/player/codecs.ts";
import {
  decodeSubtitle,
  subtitleText,
  preferredSubtitle,
  rememberSubtitle,
  restoredSubtitle,
} from "../src/player/subtitles.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  displayTitle,
  genreTags,
  heartbeatDelay,
  shouldReportProgress,
  streamQualities,
  deviceName,
  remaining,
  clock,
  chapterAt,
  chapterTime,
  parseFrameTime,
  randomFrameTime,
  home,
  resumeEpisode,
} from "../src/model.ts";
test("chapter boundaries, gaps and compact timestamps", () => {
  const chapters = [
    { start: 1, end: 209 },
    { start: 209, end: 300 },
    { start: 312, end: 400 },
  ];
  assert.equal(chapterAt([], 1), -1);
  assert.equal(chapterAt(chapters, 0), -1);
  assert.equal(chapterAt(chapters, 208.99), 0);
  assert.equal(chapterAt(chapters, 209), 1);
  assert.equal(chapterAt(chapters, 300), -1);
  assert.equal(chapterAt(chapters, 312), 2);
  assert.equal(chapterAt(chapters, 400), -1);
  assert.equal(chapterTime(1.8), "0:01");
  assert.equal(chapterTime(209), "3:29");
  assert.equal(chapterTime(3661), "1:01:01");
});
test("SAMI decoding, clear cues and final cue duration", () => {
  const raw =
    "<SYNC Start='500'><P><font>中文<BR>字幕<sync start=2100><p>&nbsp;";
  const expected = "WEBVTT\n\n00:00:00.500 --> 00:00:02.100\n中文\n字幕\n\n";
  for (const bytes of [
    Buffer.from(raw),
    Buffer.from("\ufeff" + raw, "utf16le"),
    Buffer.from("\ufeff" + raw, "utf16le").swap16(),
    Buffer.from(
      raw
        .replace("中文", "\xd6\xd0\xce\xc4")
        .replace("字幕", "\xd7\xd6\xc4\xbb"),
      "latin1",
    ),
  ])
    assert.equal(subtitleText(decodeSubtitle(bytes)), expected);
  assert.match(
    subtitleText("<sync start=1000>last"),
    /01\.000 --> 00:00:04\.000\nlast/,
  );
  assert.throws(() => subtitleText("<SYNC Start=10>&nbsp;"));
});
test("HEVC Main10 profile and HDR metadata select 10-bit hvc1", () => {
  for (const media of [
    { videoProfile: "Main10" },
    { videoProfile: "Main 10" },
    { pix_fmt: "yuv420p10le" },
    { hdr: true },
  ])
    assert.match(hevcCodec(media), /^hvc1\.2\.4\./);
  assert.match(hevcCodec({ videoProfile: "Main" }), /^hvc1\.1\./);
});
test("HDR display requires an explicit high dynamic range match", () => {
  assert.equal(
    hdrDisplaySupported((query) => ({
      matches: query === "(dynamic-range: high)",
    })),
    true,
  );
  assert.equal(
    hdrDisplaySupported(() => ({ matches: false })),
    false,
  );
  assert.equal(
    hdrDisplaySupported(() => {
      throw Error("unsupported");
    }),
    false,
  );
});
test("1440p sits between original and 1080p in all streaming menus", () => {
  assert.deepEqual(streamQualities, [
    "original",
    "1440p",
    "1080p",
    "720p",
    "480p",
  ]);
});
test("direct playback requires a compatible container, audio and display", () => {
  const movie = {
    kind: "movie",
    ext: "mp4",
    codec: "h264",
    audio: [{ codec: "aac" }],
  };
  const yes = () => true;
  const no = () => false;
  assert.equal(canDirect(movie, defaults.hdrDirect, no, yes), true);
  assert.equal(canDirect(movie, false, no, no), false);
  assert.equal(canDirect({ ...movie, ext: "mkv" }, false, yes, yes), false);
  assert.equal(
    canDirect({ ...movie, audio: [{ codec: "eac3" }] }, false, yes, yes),
    false,
  );
  const hdr = { ...movie, codec: "hevc", hdr: true };
  assert.equal(canDirect(hdr, defaults.hdrDirect, no, yes), false);
  assert.equal(canDirect(hdr, true, no, no), false);
  assert.equal(canDirect(hdr, true, no, yes), true);
  assert.equal(canDirect(hdr, defaults.hdrDirect, yes, yes), true);
});
test("direct option stays visible only for compatible or already direct playback", () => {
  assert.deepEqual(playerQualities("original", false), streamQualities);
  assert.deepEqual(playerQualities("1440p", true), [
    "direct",
    ...streamQualities,
  ]);
  assert.deepEqual(playerQualities("direct", false), [
    "direct",
    ...streamQualities,
  ]);
});
test("HEVC requires MSE and efficient decoding", async (t) => {
  const media = { videoProfile: "Main 10" };
  assert.equal(await hevcSupported(media), false);
  const mse = Object.getOwnPropertyDescriptor(globalThis, "MediaSource");
  const caps = Object.getOwnPropertyDescriptor(navigator, "mediaCapabilities");
  t.after(() => {
    if (mse) Object.defineProperty(globalThis, "MediaSource", mse);
    else delete globalThis.MediaSource;
    if (caps) Object.defineProperty(navigator, "mediaCapabilities", caps);
    else delete navigator.mediaCapabilities;
  });
  globalThis.MediaSource = {
    isTypeSupported: (type) => type.includes("hvc1.2"),
  };
  const info = { supported: true, powerEfficient: false };
  let probe;
  Object.defineProperty(navigator, "mediaCapabilities", {
    configurable: true,
    value: {
      decodingInfo: async ({ video }) => {
        probe = video;
        return info;
      },
    },
  });
  assert.equal(await hevcSupported(media), false);
  info.powerEfficient = true;
  assert.equal(await hevcSupported(media), true);
  for (const [color_transfer, expected] of [
    ["smpte2084", "pq"],
    ["arib-std-b67", "hlg"],
  ]) {
    assert.equal(
      await hevcSupported({ ...media, hdr: true, color_transfer }),
      true,
    );
    assert.equal(probe.transferFunction, expected);
    assert.equal(probe.colorGamut, "rec2020");
  }
});
test("seek timestamps", () => assert.equal(clock(3661), "01:01:01"));
test("frame timestamp parsing and clamping", () => {
  assert.equal(parseFrameTime("1260", 2700), 1260);
  assert.equal(parseFrameTime("21:00", 2700), 1260);
  assert.equal(parseFrameTime("1:01:05.5", 5000), 3665.5);
  assert.equal(parseFrameTime("01：02", 200), 62);
  assert.equal(parseFrameTime("2700", 2700), 2699.5);
  assert.equal(parseFrameTime("0", 2700), 0);
  assert.equal(parseFrameTime("", 2700), null);
  assert.equal(parseFrameTime("-5", 2700), null);
  assert.equal(parseFrameTime("1:65", 2700), null);
  assert.equal(parseFrameTime("abc", 2700), null);
  const picked = randomFrameTime(1000, 500);
  assert.ok(picked >= 80 && picked <= 880);
  assert.equal(randomFrameTime(0), 0);
});
test("SRT conversion and VTT passthrough", () => {
  const text = subtitleText(
    "\uFEFF1\r\n00:00:01,200 --> 00:00:02,000\r\n你好, world",
  );
  assert.equal(
    text,
    "WEBVTT\n\n1\n00:00:01.200 --> 00:00:02.000\n你好, world\n",
  );
  assert.equal(subtitleText(text), text.trim());
  assert.throws(() => subtitleText("bad"));
});
test("device names", () => {
  assert.equal(
    deviceName("Windows Chrome/100 Safari/500 Edg/100"),
    "Edge · Windows",
  );
  assert.equal(deviceName("iPhone Mobile Safari/605"), "Mobile Safari · iOS");
  assert.equal(deviceName("Linux Firefox/124"), "Firefox · Linux");
});
test("remaining time", () => {
  assert.equal(remaining(4380), "还剩 1 小时 13 分");
  assert.equal(remaining(1679), "还剩 28 分");
});
test("continue starts at five seconds", () =>
  assert.deepEqual(
    home([{ pos: 4.99 }, { pos: 5 }, { pos: 8, watched: 1 }])[0],
    [{ pos: 5 }],
  ));
test("prefer text subtitles with matching language", () => {
  const subs = [
    { label: "中文 (PGS)", bitmap: true },
    { label: "中文 (SRT)" },
    { label: "外挂 · movie.zh-Hans.srt", external: true },
    { label: "英语 (ASS)" },
  ];
  assert.equal(preferredSubtitle(subs, "off"), -1);
  assert.equal(preferredSubtitle(subs, "zh"), 2);
  assert.equal(preferredSubtitle(subs, "en"), 3);
  assert.equal(preferredSubtitle(subs.slice(0, 1), "zh"), -1);
});
test("on deck stays within library", () => {
  const a = {
    id: 1,
    kind: "tv",
    lib: 1,
    show: "星",
    season: 1,
    episode: 1,
    watched: 1,
    updated: 5,
  };
  const b = { ...a, id: 2, episode: 2, watched: 0 };
  const [resume, deck] = home([a, b, { ...b, id: 3, lib: 2, pos: 5 }]);
  assert.deepEqual(deck, [b]);
  assert.equal(resume[0].id, 3);
});

test("episode selection respects recency, next, unseen and completed series", () => {
  const a = { season: 1, episode: 1, updated: 0 },
    b = { ...a, episode: 2 },
    c = { ...a, season: 2 };
  assert.equal(resumeEpisode([c, b, a]), a);
  b.watched = true;
  b.updated = 2;
  assert.equal(resumeEpisode([c, b, a]), c);
  a.pos = 1;
  a.updated = 5;
  c.pos = 2;
  c.updated = 4;
  assert.equal(resumeEpisode([c, b, a]), a);
  a.watched = c.watched = true;
  assert.equal(resumeEpisode([c, b, a]), a);
});
test("subtitle locale variants and disabled bitmap", () => {
  const subs = [
    { label: "中文", bitmap: true },
    { label: "外挂 · A.CHSeng.srt", external: true },
  ];
  assert.equal(preferredSubtitle(subs, "zh-CN"), 1);
  assert.equal(preferredSubtitle(subs, "en-US"), 1);
  assert.equal(remaining(3600), "还剩 1 小时");
});
import { defaults, preferences, savePreferences } from "../src/model.ts";

function mockStorage(t) {
  const descriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage",
  );
  const storage = new Map();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => storage.get(key),
      setItem: (key, value) => storage.set(key, value),
    },
  });
  t.after(() => {
    if (descriptor)
      Object.defineProperty(globalThis, "localStorage", descriptor);
    else delete globalThis.localStorage;
  });
  return storage;
}

const movie = {
  id: 1,
  lib: 3,
  kind: "movie",
  ext: "mkv",
  subs: [
    { label: "English", sub_index: 0 },
    { label: "中文", sub_index: 1 },
    { label: "中文", sub_index: 2, bitmap: true },
  ],
};

test("HDR direct defaults off for existing profiles and persists opt-in", (t) => {
  const storage = mockStorage(t);
  storage.set("vp.web", '{"quality":"original"}');
  assert.equal(defaults.hdrDirect, false);
  assert.equal(preferences().hdrDirect, false);
  savePreferences({ ...preferences(), hdrDirect: true });
  assert.equal(preferences().hdrDirect, true);
});

test("quality, speed and size persist while incompatible direct fallback stays temporary", (t) => {
  const storage = mockStorage(t);
  for (const quality of ["auto", "direct", ...streamQualities]) {
    savePreferences({ ...defaults, quality, speed: 1.5, subsize: "大" });
    assert.equal(preferences().quality, quality);
    assert.equal(preferences().speed, 1.5);
    assert.equal(preferences().subsize, "大");
  }
  savePreferences({ ...defaults, quality: "direct" });
  for (const item of [movie, { ...movie, ext: "mp4", hdr: true }])
    assert.equal(
      initialQuality(item, preferences().quality, "1440p", -1, false),
      "1440p",
    );
  assert.equal(preferences().quality, "direct");
  assert.equal(initialQuality(movie, "720p", "original", -1), "720p");
  storage.set("vp.web", '{"quality":"bogus"}');
  assert.equal(preferences().quality, "auto");
});

test("subtitle choices follow track identity, ignore local uploads and remember off", (t) => {
  mockStorage(t);
  assert.equal(restoredSubtitle(movie, "zh"), 1);
  rememberSubtitle(movie, 2);
  rememberSubtitle(movie, movie.subs.length);
  assert.equal(
    restoredSubtitle({ ...movie, subs: [...movie.subs].reverse() }, "zh"),
    0,
  );
  assert.equal(
    restoredSubtitle({ ...movie, subs: movie.subs.slice(0, 2) }, "en"),
    0,
  );
  rememberSubtitle(movie, -1);
  assert.equal(restoredSubtitle(movie, "zh"), -1);
  assert.equal(restoredSubtitle({ ...movie, id: 2 }, "zh"), 1);
});

test("episodes inherit the latest series choice unless they have their own", (t) => {
  mockStorage(t);
  const episode = (id) => ({
    ...movie,
    id,
    kind: "tv",
    show: "Series",
    subs: [
      ...movie.subs,
      { external: true, label: "外挂 · Series.S01E" + id + ".zh.smi" },
    ],
  });
  rememberSubtitle(episode(1), 3);
  assert.equal(restoredSubtitle(episode(2), "off"), 3);
  const renamed = {
    ...episode(2),
    subs: [
      { external: true, label: "Finale.en.srt" },
      { external: true, label: "Finale.zh.srt" },
    ],
  };
  assert.equal(restoredSubtitle(renamed, "en"), 1);
  assert.equal(restoredSubtitle({ ...episode(2), lib: 4 }, "off"), -1);
  rememberSubtitle(episode(2), -1);
  assert.equal(restoredSubtitle(episode(3), "zh"), -1);
  assert.equal(restoredSubtitle(episode(1), "off"), 3);
  rememberSubtitle(episode(1), 0);
  assert.equal(restoredSubtitle(episode(3), "zh"), 0);
  assert.equal(restoredSubtitle(episode(2), "zh"), -1);
});

test("subtitle history evicts the oldest choice and tolerates unavailable storage", (t) => {
  const storage = mockStorage(t);
  for (let id = 1; id <= 201; id++) rememberSubtitle({ ...movie, id }, -1);
  assert.equal(JSON.parse(storage.get("vp.subs")).length, 200);
  assert.equal(restoredSubtitle(movie, "zh"), 1);
  assert.equal(restoredSubtitle({ ...movie, id: 201 }, "zh"), -1);
  storage.set("vp.subs", "{");
  assert.equal(restoredSubtitle(movie, "zh"), 1);
  globalThis.localStorage.getItem = globalThis.localStorage.setItem = () => {
    throw Error("blocked");
  };
  assert.doesNotThrow(() => rememberSubtitle(movie, 0));
  assert.equal(restoredSubtitle(movie, "zh"), 1);
});

test("player volume, mute and settings share vp.web across sessions", (t) => {
  const storage = mockStorage(t);
  storage.set("vp.web", '{"quality":"720p","volume":42}');
  assert.equal(preferences().muted, false);
  savePreferences({ ...preferences(), volume: 37, muted: true });
  assert.deepEqual(JSON.parse(storage.get("vp.web")), {
    ...defaults,
    quality: "720p",
    volume: 37,
    muted: true,
  });
  savePreferences({ ...preferences(), muted: false });
  assert.equal(preferences().volume, 37);
  assert.equal(preferences().muted, false);
  for (const [volume, expected] of [
    [0, 0],
    [-10, 0],
    [105, 100],
    [54.9, 55],
    [NaN, 80],
  ]) {
    savePreferences({ ...preferences(), volume });
    assert.equal(preferences().volume, expected);
  }
  storage.set("vp.web", '{"volume":-3,"muted":"false"}');
  assert.equal(preferences().volume, 0);
  assert.equal(preferences().muted, false);
});

test("genre tags are trimmed and matched as complete tokens", () => {
  const tags = genreTags(" 冒险 / 科幻, 动作、纪录片; ; ");
  assert.deepEqual(tags, ["冒险", "科幻", "动作", "纪录片"]);
  assert.ok(!tags.includes("纪录"));
  assert.deepEqual(genreTags(), []);
});
test("heartbeat retries only temporary failures, with bounded backoff", () => {
  for (const status of [401, 403, 404, 410])
    assert.equal(heartbeatDelay(status, 1), null);
  assert.equal(heartbeatDelay(undefined, 0), 5000);
  assert.equal(heartbeatDelay(undefined, 1), 1000);
  assert.equal(heartbeatDelay(503, 4), 8000);
  assert.equal(heartbeatDelay(503, 5), null);
});
test("paused playback only flushes a changed position on explicit events", () => {
  assert.equal(shouldReportProgress(0, 4, true, false), false);
  assert.equal(shouldReportProgress(4, 4, true, true), false);
  assert.equal(shouldReportProgress(4, 5, true, true), true);
  assert.equal(shouldReportProgress(4, 6, false, false), false);
  assert.equal(shouldReportProgress(4, 7, false, false), true);
  assert.equal(shouldReportProgress(7, 3, false, false), true);
});

test("display titles preserve the stored title and meaningful brackets", () => {
  const item = { title: "旅途 [abcdefghijk] #旅行 #日记", kind: "movie" };
  assert.equal(displayTitle(item), "旅途");
  assert.equal(item.title, "旅途 [abcdefghijk] #旅行 #日记");
  assert.equal(
    displayTitle({ ...item, title: "旅途 [导演版]" }),
    "旅途 [导演版]",
  );
  assert.equal(displayTitle({ ...item, title: "04" }), "04");
  assert.equal(displayTitle({ title: "04", kind: "tv" }), "第 4 集");
});
