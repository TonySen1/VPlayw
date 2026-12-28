import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  mkdtempSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

process.chdir(fileURLToPath(new URL("..", import.meta.url)));
mkdirSync(".verify", { recursive: true });
const tmp = mkdtempSync(".verify/run-"),
  project = "vp" + randomUUID().slice(0, 8),
  arm = project + "-arm";
Object.assign(process.env, {
  VPLAYW_IMAGE: "vplayw:amd64",
  VPLAYW_PORT: "0",
  VPLAYW_BIND: "127.0.0.1",
  VPLAYW_MEDIA: "./" + tmp,
});
const run = (exe, ...args) =>
  execFileSync(exe, args, {
    encoding: "utf8",
    timeout: 90000,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
const docker = (...args) => run("docker", ...args);
const compose = (...args) => docker("compose", "-p", project, ...args);
const exec = (...args) => compose("exec", "-T", "vplayw", ...args);
const ff = (...args) =>
  run("ffmpeg", "-hide_banner", "-loglevel", "error", "-y", ...args);
let base = "",
  cookie = "";
async function until(f, seconds = 40) {
  let error;
  for (let i = 0; i < seconds * 2; i++) {
    try {
      const result = await f();
      if (result) return result;
    } catch (e) {
      error = e;
    }
    await sleep(500);
  }
  throw error || Error("timeout " + f);
}
async function get(url, status = 200, headers = {}) {
  const r = await fetch(base + url, {
    headers: { cookie, ...headers },
    signal: AbortSignal.timeout(30000),
  });
  assert.equal(r.status, status, url + " HTTP " + r.status);
  return r;
}
async function api(op, data = {}, status = 200) {
  const r = await fetch(base + "/api/" + op, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(30000),
  });
  const body = await r.json();
  assert.equal(r.status, status, op + " " + JSON.stringify(body).slice(0, 160));
  if (r.headers.has("set-cookie"))
    cookie = r.headers.get("set-cookie").split(";")[0];
  return body;
}
const admin = { name: "Admin", password: randomUUID() },
  kid = { name: "Kid", password: "0421", age: 10 };
function generate() {
  for (const dir of ["movie", "other", "tv", "music", "photo"])
    mkdirSync(tmp + "/" + dir);
  mkdirSync(tmp + "/movie/nested");
  const film = tmp + "/movie/nested/星际.2024";
  writeFileSync(
    film + ".zh.srt",
    "1\n00:00:00,200 --> 00:00:02,000\nVPlayw test\n\n",
  );
  writeFileSync(
    film + ".nfo",
    `<movie><title>星际</title><genre>科幻</genre><plot>${"远航".repeat(260)}</plot><actor><name>Test</name></actor>${Array.from({ length: 36 }, (_, i) => `<actor><name>演员${i}</name></actor>`).join("")}<mpaa>PG</mpaa></movie>`,
  );
  ff(
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=480x270:rate=24",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=880",
    "-i",
    film + ".zh.srt",
    "-map",
    "0",
    "-map",
    "1",
    "-map",
    "2",
    "-map",
    "3",
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-g",
    "24",
    "-c:a",
    "aac",
    "-c:s",
    "mov_text",
    "-t",
    "32",
    "-movflags",
    "faststart",
    film + ".mp4",
  );
  mkdirSync(tmp + "/tv/大明风华(2019) 4K");
  for (const ep of [1, 2])
    ff(
      "-i",
      film + ".mp4",
      "-t",
      "5",
      "-map",
      "0:v",
      "-map",
      "0:a:0",
      "-c",
      "copy",
      tmp + "/tv/大明风华(2019) 4K/0" + ep + ".mp4",
    );
  ff(
    "-i",
    film + ".mp4",
    "-t",
    "4",
    "-vn",
    "-metadata",
    "album=Orbit",
    tmp + "/music/01 - Tune.mp3",
  );
  ff("-i", film + ".mp4", "-frames:v", "1", tmp + "/photo/Sky.jpg");
  const dir = tmp + "/tv/大明风华(2019) 4K/";
  mkdirSync(dir + "metadata");
  for (const [path, color, size] of [
    [dir + "folder.jpg", "red", "200x300"],
    [dir + "metadata/01.JPG", "blue", "320x180"],
    [dir + "logo.png", "green", "160x80"],
    [dir + "LANDSCAPE.WebP", "yellow", "320x180"],
    [dir + "backdrop.jpeg", "blue", "400x200"],
    [tmp + "/movie/Poster.PNG", "red", "200x300"],
    [film + "-thumb.jpg", "green", "240x160"],
    [tmp + "/movie/fanart.jpg", "blue", "320x180"],
    [tmp + "/movie/logo.png", "green", "160x80"],
    [tmp + "/poster.jpg", "purple", "250x150"],
  ]) {
    ff(
      "-f",
      "lavfi",
      "-i",
      "color=c=" + color + ":s=" + size,
      "-frames:v",
      "1",
      path,
    );
  }
  ff(
    "-f",
    "lavfi",
    "-i",
    "color=red:size=250x100",
    "-frames:v",
    "1",
    tmp + "/attached.png",
  );
  ff(
    "-i",
    film + ".mp4",
    "-i",
    tmp + "/attached.png",
    "-map",
    "0",
    "-map",
    "1:v",
    "-c",
    "copy",
    "-disposition:v:1",
    "attached_pic",
    tmp + "/embedded.mp4",
  );
  copyFileSync(tmp + "/embedded.mp4", film + ".mp4");
  assert.match(
    run(
      "ffprobe",
      "-v",
      "error",
      "-select_streams",
      "v:1",
      "-show_entries",
      "stream_disposition=attached_pic",
      film + ".mp4",
    ),
    /attached_pic=1/,
  );
  mkdirSync(tmp + "/movie/nested/sUbS");
  copyFileSync(film + ".zh.srt", tmp + "/movie/nested/Alien.zh-Hans.srt");
  copyFileSync(film + ".zh.srt", tmp + "/movie/nested/sUbS/different.SRT");
  writeFileSync(tmp + "/other/bad.mp4", "broken");
}
// A white 64x16 PGS rectangle on a black canvas from 0.2 to 2.2s.
async function verifyBitmap() {
  const packet = (pts, type, bytes) => {
    const header = Buffer.alloc(13);
    header.write("PG");
    header.writeUInt32BE(pts * 90000, 2);
    header[10] = type;
    header.writeUInt16BE(bytes.length, 11);
    return Buffer.concat([header, Buffer.from(bytes)]);
  };
  const canvas = [1, 64, 0, 180, 0x10];
  const rle = Array.from({ length: 16 }, () => [0, 0xc0, 64, 1, 0, 0]).flat();
  writeFileSync(
    tmp + "/box.sup",
    Buffer.concat([
      packet(0.2, 22, [
        ...canvas,
        0,
        0,
        128,
        0,
        0,
        1,
        0,
        0,
        0,
        0,
        0,
        128,
        0,
        100,
      ]),
      packet(0.2, 23, [1, 0, 0, 128, 0, 100, 0, 64, 0, 16]),
      packet(0.2, 20, [0, 0, 1, 235, 128, 128, 255]),
      packet(0.2, 21, [
        0,
        0,
        0,
        192,
        0,
        0,
        rle.length + 4,
        0,
        64,
        0,
        16,
        ...rle,
      ]),
      packet(0.2, 128, []),
      packet(2.2, 22, [...canvas, 0, 1, 0, 0, 0, 0]),
      packet(2.2, 128, []),
    ]),
  );
  ff(
    "-f",
    "lavfi",
    "-i",
    "color=black:s=320x180:d=6",
    "-f",
    "sup",
    "-i",
    tmp + "/box.sup",
    "-map",
    "0",
    "-map",
    "1",
    "-c:v",
    "libx264",
    "-c:s",
    "copy",
    tmp + "/other/Bitmap.mkv",
  );
  await api("scan");
  const item = await until(async () =>
    (await api("catalog")).items.find((x) => x.title === "Bitmap"),
  );
  assert(item.subs[0].bitmap);
  await api("start", { id: item.id, quality: "original", burnSub: 3 }, 400);
  const stream = await api("start", {
    id: item.id,
    quality: "original",
    burnSub: 0,
  });
  assert.equal(stream.mode, "HLS");
  const ts = (await (await get(stream.url)).text())
    .split("\n")
    .find((x) => x.endsWith(".ts"));
  writeFileSync(
    tmp + "/burn.ts",
    Buffer.from(
      await (await get(stream.url.replace("index.m3u8", ts))).arrayBuffer(),
    ),
  );
  const pixel = execFileSync("ffmpeg", [
    "-v",
    "error",
    "-i",
    tmp + "/burn.ts",
    "-ss",
    "1",
    "-frames:v",
    "1",
    "-vf",
    "crop=4:4:150:106",
    "-pix_fmt",
    "gray",
    "-f",
    "rawvideo",
    "pipe:1",
  ]);
  assert(pixel[0] > 200, "PGS overlay missing");
  await api("stop", stream);
  console.log("PASS PGS overlay pixels and invalid track rejection");
}
async function test() {
  generate();
  compose("up", "-d", "--no-build");
  base = "http://" + compose("port", "vplayw", "8096");
  await until(() => get("/api/health"));
  const html = await (await get("/")).text();
  const assets = [...html.matchAll(/(?:href|src)="(\/assets\/[^"]+)"/g)];
  assert(assets.length >= 2);
  for (const [, src] of assets)
    assert((await (await get(src)).arrayBuffer()).byteLength > 100);
  await api("catalog", {}, 401);
  await api("setup", admin);
  await api("setup", admin, 400);
  await api("login", admin);
  const options = {
    name: "客厅",
    language: "en-US",
    watch: false,
    interval: 80,
    defaultAge: 16,
    quality: "1080p",
    hardware: "nvenc",
    trickplay: true,
    maxTranscodes: 2,
    preset: "fast",
    timeout: 20,
    days: 4,
  };
  await api("settings", options);
  assert.deepEqual((await api("catalog")).settings, options);
  await api("settings", { days: 0 }, 400);
  await api("password", {
    current: admin.password,
    password: "new" + admin.password,
  });
  admin.password = "new" + admin.password;
  await api("login", admin);
  await api("user", kid);
  await api("login", { ...kid, password: "1234" }, 400);
  await api("login", kid);
  await api("scan", {}, 403);
  await api("login", admin);
  await api(
    "library",
    { name: "escape", kind: "movie", roots: ["/media/../config"] },
    403,
  );
  console.log("PASS web assets, JWT, setup, PIN and path rejection");
  for (const kind of ["movie", "tv", "photo", "music"])
    await api("library", {
      kind,
      name: kind,
      roots: ["/media/" + kind, ...(kind === "movie" ? ["/media/other"] : [])],
    });
  await api("scan");
  let cat;
  await until(async () => {
    cat = await api("catalog");
    return cat.items.length === 5 && !cat.scan.running;
  });
  assert.equal(cat.libs.length, 4);
  assert(cat.scan.warnings.some((s) => s.includes("bad.mp4")));
  const movie = cat.items.find((x) => x.title.includes("星际")),
    id = movie.id;
  const eps = cat.items
    .filter((x) => x.kind === "tv")
    .sort((a, b) => a.episode - b.episode);
  assert.equal(eps[1].episode, 2);
  const candidates = await api("artworkCandidates", { id: eps[0].id });
  assert.deepEqual(
    candidates.map((x) => x.name).sort(),
    ["folder.jpg", "01.JPG", "LANDSCAPE.WebP", "backdrop.jpeg"].sort(),
  );
  assert(!candidates.some((x) => x.name.includes("logo")));
  const movieArt = await api("artworkCandidates", { id });
  assert.deepEqual(
    movieArt.map((x) => x.name).sort(),
    ["Poster.PNG", "fanart.jpg", "星际.2024-thumb.jpg"].sort(),
  );
  const dimension = async (url) => {
    const file = tmp + "/check.jpg";
    writeFileSync(file, Buffer.from(await (await get(url)).arrayBuffer()));
    return run(
      "ffprobe",
      "-v",
      "error",
      "-show_entries",
      "stream=width,height",
      "-of",
      "csv=p=0:s=x",
      file,
    );
  };
  assert.equal(await dimension("/asset/" + eps[0].id + "/cover"), "800x1200");
  assert.equal(await dimension("/asset/" + eps[0].id + "/bg"), "1280x640");
  assert.equal(await dimension("/asset/" + id + "/cover"), "800x1200");
  await get("/asset/" + id + "/local/999", 403);
  await get(candidates[0].url, 401, { cookie: "" });
  const child = cat.users.find((x) => x.name === kid.name);
  await api("avatar", {
    id: child.id,
    data: readFileSync(tmp + "/photo/Sky.jpg").toString("base64"),
  });
  assert.equal(await dimension("/asset/avatar/" + child.id), "256x256");
  await get("/asset/avatar/" + child.id, 401, { cookie: "" });
  await api("avatar", { data: "YWJj" }, 400);
  console.log(
    "PASS folder beats thumbnail, case-insensitive artwork, root boundaries, admin avatar crop",
  );
  assert.deepEqual(
    [movie.codec, movie.width, movie.height],
    ["h264", 480, 270],
  );
  console.log("PASS H.264 with embedded 250x100 PNG");
  assert.equal(movie.audio.length, 2);
  assert.equal(movie.subs.length, 4);
  assert(movie.subs.some((x) => x.path === "sUbS/different.SRT"));
  assert(movie.subs.some((x) => x.label === "外挂 · Alien.zh-Hans.srt"));
  assert.equal(movie.cast[0], "Test");
  assert.equal(movie.age, 8);
  assert.equal(cat.items.find((x) => x.kind === "music").album, "Orbit");
  for (const item of cat.items)
    for (const asset of ["cover", "bg"])
      assert(
        (await (await get("/asset/" + item.id + "/" + asset)).arrayBuffer())
          .byteLength > 200,
      );
  for (let i = 0; i < movie.subs.length; i++)
    assert.match(
      await (await get("/asset/" + id + "/" + i)).text(),
      /^WEBVTT[\s\S]*VPlayw test/,
    );
  await api("login", kid);
  assert.equal((await api("catalog")).items.length, 1);
  await api("avatar", { id: cat.user.id, clear: true }, 403);
  await api("artworkCandidates", { id }, 403);
  await get(movieArt[0].url, 403);
  await api("avatar", { clear: true });
  assert.equal((await api("catalog")).user.avatar, "");
  await api("artwork", { id, kind: "bg", seconds: 1 }, 403);
  await api("diagnostics", {}, 403);
  await api("start", { id: eps[0].id, quality: "direct" }, 403);
  await api("progress", { ids: [id, eps[0].id], watched: true }, 403);
  await get("/asset/" + eps[0].id + "/cover", 403);
  await api("login", admin);
  for (const kind of ["collection", "playlist"])
    await api("list", { kind, name: kind, items: [id, eps[0].id] });
  await api("progress", { id: eps[0].id, watched: true });
  await api("progress", { id, pos: 8 });
  console.log(
    "PASS 4 libraries, 5 items, damaged file warning, covers, NFO, four WebVTT tracks, age controls",
  );
  const direct = await api("start", { id, quality: "direct" });
  assert.equal(direct.mode, "Direct Play");
  const range = await get(direct.url, 206, { Range: "bytes=16-1039" });
  assert.equal((await range.arrayBuffer()).byteLength, 1024);
  await get(direct.url, 401, { cookie: "" });
  await api("beat", { sid: direct.sid, pos: 8 });
  assert.equal((await api("activity"))[0].mode, "Direct Play");
  const hls = await api("start", {
    id,
    quality: "480p",
    audio: 1,
    offset: 5,
    previous: direct.sid,
  });
  await get(direct.url, 403);
  const manifest = await (await get(hls.url)).text();
  assert.match(manifest, /#EXT-X-PLAYLIST-TYPE:EVENT/);
  const ts = manifest.split("\n").find((x) => x.endsWith(".ts"));
  assert(ts);
  const path = hls.url.replace("index.m3u8", ts);
  await get(path, 401, { cookie: "" });
  const bytes = Buffer.from(await (await get(path)).arrayBuffer());
  assert(bytes.length > 1024);
  writeFileSync(tmp + "/chunk.ts", bytes);
  ff("-xerror", "-i", tmp + "/chunk.ts", "-f", "null", "-");
  const session = (await api("activity"))[0];
  assert.equal(session.mode, "HLS");
  assert(session.bitrate);
  await api("stop", hls);
  assert.equal(exec("ls", "-A", "/transcode/vplayw"), "");
  assert(!compose("top").includes("ffmpeg"));
  console.log(
    "PASS Range 206 / 1024 bytes, HLS seek & audio 2, decoded TS",
    bytes.length,
    "bytes, sessions reaped",
  );
  await api("login", kid);
  const family = await api("start", { id, quality: "direct" });
  await api("activity", {}, 403);
  await api("login", admin);
  await api("stop", family);
  assert.equal((await api("activity")).length, 0);
  if (process.argv.includes("--idle")) {
    await api("start", { id, quality: "1080p" });
    await until(async () => !(await api("activity")).length, 55);
    assert.equal(exec("ls", "-A", "/transcode/vplayw"), "");
    assert(!compose("top").includes("ffmpeg"));
    console.log("PASS heartbeat expiry removed HLS files and processes");
  }
  const member = (await api("catalog")).users.find((x) => x.name === kid.name);
  await api("member", { id: member.id, age: 16, password: "8391" });
  await api("login", kid, 400);
  await api("login", { ...kid, password: "8391" });
  assert.equal((await api("catalog")).items.length, 5);
  await api("login", admin);
  await api("deleteMember", { id: member.id });
  await api("login", { ...kid, password: "8391" }, 400);
  assert.equal(eps[0].show, "大明风华");
  await api("season", { id: eps[0].id, watched: true });
  assert(
    (await api("catalog")).items
      .filter((x) => x.kind === "tv")
      .every((x) => x.watched),
  );
  await api("progress", { id: eps[1].id, pos: 4, watched: false });
  await api("edit", { id, title: movie.title, genre: "太空", age: 8 });
  await api("refresh", { id });
  await until(async () => {
    const x = (await api("catalog")).items.find((x) => x.id === id);
    return x.art !== movie.art && x.genre === "太空";
  });
  console.log(
    "PASS settings, hardware fallback, password, PIN reset, deletion, season and single refresh",
  );
  await api("artwork", { id, kind: "cover", data: "YWJj" }, 400);
  await api(
    "artwork",
    {
      id,
      kind: "cover",
      data: Buffer.from("RIFF1234WEBPbad").toString("base64"),
    },
    400,
  );
  for (const ext of ["png", "webp"]) {
    const name = tmp + "/frame." + ext;
    ff("-i", tmp + "/photo/Sky.jpg", "-frames:v", "1", name);
    await api("artwork", {
      id,
      kind: "bg",
      data: readFileSync(name).toString("base64"),
    });
    const image = Buffer.from(
      await (await get("/asset/" + id + "/bg")).arrayBuffer(),
    );
    assert.equal(image.readUInt16BE(0), 0xffd8);
  }
  await api("artwork", { id: eps[0].id, kind: "bg", seconds: 1, series: true });
  await api("edit", {
    id: eps[0].id,
    series: true,
    title: "明朝",
    tags: ["历史"],
    cast: ["甲"],
    locked: ["title", "cast", "tags"],
  });
  await api("refresh", { id: eps[0].id });
  const updated = (await api("catalog")).items.filter((x) => x.kind === "tv");
  assert(
    updated.every(
      (x) =>
        x.show === "明朝" &&
        x.customBg &&
        x.cast[0] === "甲" &&
        x.tags[0] === "历史",
    ),
  );
  assert.equal(updated[0].customBg, updated[1].customBg);
  assert(
    (await (await get("/asset/" + eps[1].id + "/bg")).arrayBuffer())
      .byteLength > 200,
  );
  console.log("PASS series artwork, frame, field locks and security");
  if (process.argv.includes("--browser")) {
    const { verify } = await import("./web.mjs");
    await api("user", { name: "Viewer", password: "5726", age: 18 });
    await verify(base, admin, tmp + "/photo/Sky.jpg");
    const savedList = (await api("catalog")).lists.find(
      (x) => x.name === "批量建集验证",
    );
    assert.equal(savedList.kind, "collection");
    assert.deepEqual([...savedList.items].sort(), eps.map((x) => x.id).sort());
    await api("removeList", { id: savedList.id });
    console.log(
      "PASS saved collection contains exactly the selected episode IDs",
    );
    const viewer = (await api("catalog")).users.find(
      (x) => x.name === "Viewer",
    );
    await api("deleteMember", { id: viewer.id });
  }
  await api("progress", { id, pos: 8 });
  await api("start", { id, quality: "720p" });
  compose("restart", "vplayw");
  base = "http://" + compose("port", "vplayw", "8096");
  await until(() => get("/api/health"));
  cat = await api("catalog");
  assert.equal(cat.items.find((x) => x.id === id).pos, 8);
  assert.deepEqual(cat.settings, options);
  assert.equal(cat.users.length, 1);
  if (process.argv.includes("--browser")) {
    const x = cat.items.find((x) => x.id === id);
    assert.equal(x.title, "星际 · 导演版");
    assert(x.customCover);
  }
  assert.equal(cat.lists.length, 2);
  assert.equal(cat.items.length, 5);
  assert.equal(exec("ls", "-A", "/transcode/vplayw"), "");
  console.log(
    "PASS restart persisted catalog, lists, JWT and position, empty transcode directory",
  );
  ff(
    "-i",
    tmp + "/movie/nested/星际.2024.mp4",
    "-map",
    "0:v:0",
    "-map",
    "0:a:0",
    "-c:v",
    "copy",
    "-c:a",
    "flac",
    "-t",
    "8",
    tmp + "/other/CopyTest.mkv",
  );
  await api("scan");
  const mkv = await until(async () =>
    (await api("catalog")).items.find((x) => x.title === "CopyTest"),
  );
  const passthrough = await api("start", { id: mkv.id, quality: "original" });
  assert.equal(passthrough.mode, "Direct Stream");
  const manifestCopy = await (await get(passthrough.url)).text();
  assert.match(manifestCopy, /#EXT-X-PLAYLIST-TYPE:EVENT/);
  const first = manifestCopy.split("\n").find((x) => x.endsWith(".ts"));
  const segment = tmp + "/direct.ts";
  writeFileSync(
    segment,
    Buffer.from(
      await (
        await get(passthrough.url.replace("index.m3u8", first))
      ).arrayBuffer(),
    ),
  );
  ff("-xerror", "-i", segment, "-f", "null", "-");
  const codecs = run(
    "ffprobe",
    "-v",
    "error",
    "-show_entries",
    "stream=codec_name,channels",
    "-of",
    "json",
    segment,
  );
  assert.deepEqual(
    JSON.parse(codecs).streams.map((x) => x.codec_name),
    ["h264", "aac"],
  );
  assert.equal(JSON.parse(codecs).streams[1].channels, 2);
  assert.equal(
    (await api("beat", { sid: passthrough.sid, pos: 1 })).mode,
    "Direct Stream",
  );
  const hashFrame = (file) =>
    run(
      "ffmpeg",
      "-v",
      "error",
      "-i",
      file,
      "-map",
      "0:v:0",
      "-frames:v",
      "1",
      "-f",
      "md5",
      "-",
    );
  assert.equal(hashFrame(segment), hashFrame(tmp + "/other/CopyTest.mkv"));
  await api("stop", passthrough);
  console.log(
    "PASS MKV H264 Direct Stream, matching frame, stereo AAC and decoded TS",
  );
  await verifyBitmap();
  docker(
    "run",
    "--platform",
    "linux/arm64",
    "-d",
    "--name",
    arm,
    "-p",
    "127.0.0.1::8096",
    "vplayw:arm64",
  );
  base = "http://" + docker("port", arm, "8096/tcp");
  await until(() => get("/api/health"));
  assert.match(await (await get("/")).text(), /VPlayw/);
  assert.equal(docker("exec", arm, "uname", "-m"), "aarch64");
  const version = docker("exec", arm, "ffmpeg", "-version").split("\n")[0];
  assert.match(version, /ffmpeg version/);
  console.log("PASS arm64 aarch64 health and UI HTTP 200", version);
}
try {
  await test();
} catch (e) {
  try {
    console.error(compose("logs", "--tail", "8").slice(-1200));
    console.error((await api("catalog")).scan);
  } catch {}
  throw e;
} finally {
  try {
    docker("rm", "-f", arm);
  } catch {}
  compose("down", "-v");
  rmSync(tmp, { recursive: true, force: true });
  console.log("Cleaned", project);
}
