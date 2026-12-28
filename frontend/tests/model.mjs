import test from "node:test";
import assert from "node:assert/strict";
import {
  subtitleText,
  deviceName,
  remaining,
  clock,
  parseFrameTime,
  randomFrameTime,
  home,
  resumeEpisode,
  preferredSubtitle,
} from "../src/model.ts";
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

test("player volume, mute and settings share vp.web across sessions", (t) => {
  const descriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage",
  );
  const storage = new Map([["vp.web", '{"quality":"720p","volume":42}']]);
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
