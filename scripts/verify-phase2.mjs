import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { writeFileSync, readFileSync, unlinkSync } from "node:fs";
import { chromium } from "../.verify/node_modules/playwright-core/index.mjs";

const name = "vp-phase-" + randomUUID().slice(0, 8);
const docker = (...args) =>
  execFileSync("docker", args, { encoding: "utf8", timeout: 120000 }).trim();
const exec = (...args) => docker("exec", name, ...args);
let base,
  cookie = "",
  browser;
const admin = { name: "tester", password: randomUUID() };
async function api(op, data = {}) {
  const r = await fetch(base + "/api/" + op, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie },
    body: JSON.stringify(data),
  });
  if (r.headers.has("set-cookie"))
    cookie = r.headers.get("set-cookie").split(";")[0];
  const v = await r.json();
  assert(r.ok, op + JSON.stringify(v).slice(0, 100));
  return v;
}
async function until(fn) {
  for (let i = 0; i < 120; i++) {
    const v = await fn();
    if (v) return v;
    await wait(500);
  }
  throw Error("timeout " + fn);
}
async function restore(body, mode = "replace") {
  const r = await fetch(base + "/backup/" + mode, {
    method: "POST",
    headers: { cookie },
    body,
  });
  const v = await r.json();
  assert(r.ok, JSON.stringify(v));
  assert(v.snapshot.startsWith("before-"));
  if (v.full) await api("login", admin);
}
async function backup(config) {
  const files = await api("backups", { action: "create", config, art: true });
  const entry = files.find(
    (f) =>
      f.name.endsWith(config ? ".json" : ".db") && !f.name.startsWith("before"),
  );
  const r = await fetch(base + "/backup/" + entry.name, {
    headers: { cookie },
  });
  assert(r.ok);
  return Buffer.from(await r.arrayBuffer());
}
try {
  docker(
    "run",
    "--rm",
    "-d",
    "--name",
    name,
    "--gpus",
    "all",
    "-e",
    "HWACCEL=nvenc",
    "-p",
    "127.0.0.1::8096",
    "-v",
    "vplayw_nas_movie:/source:ro",
    "vplayw:amd64",
  );
  base = "http://" + docker("port", name, "8096/tcp");
  await until(() =>
    fetch(base + "/api/health")
      .then((r) => r.ok)
      .catch(() => false),
  );
  await api("setup", admin);
  const diag = await api("diagnostics");
  console.log(diag.gpu, diag.encoders);
  assert(diag.encoders.includes("nvenc"));
  await api("settings", { watch: false });
  await wait(1200);
  exec(
    "sh",
    "-ec",
    'mkdir -p /media; f=$(find /source/Alita* -iname "*.mkv" | head -1); ffmpeg -loglevel error -ss 120 -i "$f" -t 24 -map 0:v:0 -map 0:a:0 -c copy /media/clip.mkv',
  );
  await api("library", { name: "Scale", kind: "movie", roots: ["/media"] });
  const movie = await until(async () => (await api("bootstrap")).items[0]);
  const { id, lib } = movie;
  const start = performance.now();
  const streams = await Promise.all(
    Array.from({ length: 4 }, () => api("start", { id, quality: "1080p" })),
  );
  assert.equal((await api("activity")).length, 4);
  assert.equal(
    docker("top", name, "-eo", "pid,comm")
      .split("\n")
      .filter((x) => x.includes("ffmpeg")).length,
    4,
  );
  await until(
    () =>
      exec(
        "sh",
        "-c",
        "grep -l ENDLIST /transcode/vplayw/*/*.m3u8 2>/dev/null | wc -l",
      ) === "4",
  );
  const elapsed = (performance.now() - start) / 1000;
  assert(
    (await api("activity")).every((x) => x.encoder === "NVENC" && !x.fallback),
  );
  const segments = exec(
    "sh",
    "-ec",
    'set -- /transcode/vplayw/*/*.ts; echo $#; for f;do ffmpeg -v error -xerror -i "$f" -f null -;done',
  );
  console.log(
    "segments",
    segments,
    "elapsed",
    elapsed,
    "duration",
    movie.duration,
  );
  assert(+segments >= 40);
  await Promise.all(streams.map((x) => api("stop", x)));
  assert.equal(exec("ls", "-A", "/transcode/vplayw"), "");
  assert(!docker("top", name).includes("ffmpeg"));
  console.log(
    "4x HLS",
    elapsed,
    "s for",
    movie.duration,
    "s",
    segments,
    "decoded TS",
  );
  assert(elapsed < movie.duration);
  const sheet = await until(async () => {
    const s = await api("trickplay", { id });
    return s.frames && s;
  });
  assert(sheet.frames.length > 1 && sheet.frames.length <= 240);
  const url = base + "/preview/" + id + "/" + sheet.key;
  assert.equal((await fetch(url)).status, 401);
  assert(
    (await (await fetch(url, { headers: { cookie } })).arrayBuffer())
      .byteLength > 2000,
  );
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  async function login(hash) {
    await page
      .context()
      .addCookies([
        { name: cookie.split("=")[0], value: cookie.split("=")[1], url: base },
      ]);
    await page.goto(base + "/#/" + hash);
    await page.reload();
  }
  await login("item/" + id);
  await page.locator(".detail .gold").click();
  await page.locator(".timeline input").hover();
  const colors = await page.locator(".previewFrame").evaluate(async (el) => {
    const image = new Image();
    image.src = getComputedStyle(el).backgroundImage.slice(5, -2);
    await image.decode();
    const c = document.createElement("canvas").getContext("2d");
    const [x, y] = getComputedStyle(el)
      .backgroundPosition.split(" ")
      .map(parseFloat);
    c.drawImage(image, x, y);
    return new Set(c.getImageData(0, 0, 160, 90).data).size;
  });
  assert(colors > 30);
  console.log(
    "Chrome preview",
    sheet.frames.length,
    "frames",
    colors,
    "levels",
  );
  await page.goto("about:blank");
  const original = (await api("bootstrap")).settings.name;
  await api("avatar", {
    data: exec("sh", "-ec", "base64 -w0 /config/art/" + movie.art + ".jpg"),
  });
  const avatar = (await api("bootstrap")).user.avatar;
  const full = await backup(false);
  await api("avatar", { clear: true });
  await api("settings", { name: "changed" });
  await wait(1200);
  await restore(full);
  assert.equal((await api("bootstrap")).settings.name, original);
  assert.equal((await api("bootstrap")).user.avatar, avatar);
  assert(exec("stat", "-c", "%s", "/config/art/avatar-" + avatar + ".jpg") > 0);
  const config = await backup(true);
  assert(!config.includes("argon2") && !config.includes('"hash"'));
  await api("settings", { name: "changed" });
  await wait(1200);
  await restore(config, "merge");
  assert.equal((await api("bootstrap")).settings.name, original);
  await restore(config);
  const broken = JSON.parse(config);
  broken.libs[0].name = "should rollback";
  broken.lists = [{ kind: "invalid" }];
  for (const body of [full.subarray(0, 1024), "bad", JSON.stringify(broken)])
    assert.equal(
      (
        await fetch(base + "/backup/replace", {
          method: "POST",
          body,
          headers: { cookie },
        })
      ).status,
      400,
    );
  assert.equal((await api("bootstrap")).libs[0].name, "Scale");
  assert(
    (await api("backups")).filter((f) => f.name.startsWith("before")).length >=
      3,
  );
  console.log(
    "PASS WAL backup, replace, JSON merge/replace, corruption, snapshots",
  );
  const file = ".verify/" + name + ".db";
  writeFileSync(file, full);
  try {
    execFileSync("python", [
      "-c",
      `import sqlite3,sys
c=sqlite3.connect(sys.argv[1])
c.execute("""WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<9999)
INSERT INTO media(lib,path,stamp,data) SELECT lib,path||i,stamp,json_set(data,'$.title','Sample '||i,'$.year',2000+i%20) FROM media,seq WHERE id=1""")
c.commit()`,
      file,
    ]);
    await restore(readFileSync(file));
  } finally {
    unlinkSync(file);
  }
  for (const [op, data] of [
    ["bootstrap", {}],
    ["items", { lib, offset: 9800 }],
    ["search", { q: "Sample 9999" }],
  ]) {
    const t = performance.now(),
      r = await api(op, data);
    console.log(
      op,
      r.total,
      r.items.length,
      Math.round(performance.now() - t),
      "ms",
    );
    if (op === "items") assert.equal(r.total, 10000);
    if (op === "search") assert.equal(r.total, 1);
  }
  await login("lib/" + lib);
  await page.locator(".grid article").first().waitFor();
  const stats = await page.evaluate(async () => {
    let max = 0;
    const times = [];
    for (let i = 0; i < 120; i++) {
      times.push(await new Promise(requestAnimationFrame));
      scrollTo(0, i * 300);
      max = Math.max(max, document.querySelectorAll(".grid article").length);
    }
    return { max, fps: 119000 / (times.at(-1) - times[0]) };
  });
  assert(stats.max < 150);
  console.log("Chrome", stats);
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await page.locator(".grid article").first().waitFor();
  await page.getByRole("button", { name: "多选", exact: true }).click();
  await page.getByText("全选当前", { exact: false }).first().click();
  await page
    .getByText(/已选 10000/)
    .first()
    .waitFor();
  await page.goto("about:blank");
  // Copy only media metadata and library definitions. Credentials never leave the production volume.
  const source = execFileSync(
    "docker",
    [
      "run",
      "--rm",
      "--network",
      "none",
      "-v",
      "vplayw_config:/src:ro",
      "rust:1-bookworm",
      "python3",
      "-c",
      `import sqlite3,json
c=sqlite3.connect('file:/src/library.db?mode=ro',uri=True)
c.execute("BEGIN")
print(json.dumps([c.execute("select id,name,kind,roots from libs").fetchall(),c.execute("select id,lib,path,stamp,data,edits from media").fetchall()]))`,
    ],
    { maxBuffer: 128 * 1024 * 1024 },
  );
  writeFileSync(file, full);
  try {
    execFileSync(
      "python",
      [
        "-c",
        `import sqlite3,sys,json
c=sqlite3.connect(sys.argv[1])
libs,media=json.load(sys.stdin)
c.executescript('DELETE FROM media;DELETE FROM libs;')
c.executemany("insert into libs values (?,?,?,?)",libs)
c.executemany("insert into media values (?,?,?,?,?,?)",media)
c.commit()`,
        file,
      ],
      { input: source },
    );
    await restore(readFileSync(file));
  } finally {
    unlinkSync(file);
  }
  const count = (await api("sync")).count;
  const before = performance.now();
  const home = await api("bootstrap");
  console.log(
    "NAS",
    count,
    "bootstrap",
    Math.round(performance.now() - before),
    "ms",
    JSON.stringify(home).length,
    "chars",
  );
  assert(count >= 6000 && home.items.length === 30);
  const t = performance.now();
  await login("home");
  await page.locator(".hero h1").waitFor();
  console.log("NAS Chrome home", Math.round(performance.now() - t), "ms");
  const first = home.libs[0];
  await page.goto(base + "/#/lib/" + first.id);
  await page.locator(".grid article").first().waitFor();
  console.log("PASS NAS metadata, virtual grid & select all");
} catch (e) {
  console.error(docker("logs", "--tail", "5", name).slice(-500));
  throw e;
} finally {
  await browser?.close();
  docker("stop", "-t", "5", name);
}
