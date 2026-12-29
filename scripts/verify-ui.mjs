// Run from the repository root after building frontend. No live server or accounts.
import assert from "node:assert/strict";
import { chromium } from "../.verify/node_modules/playwright-core/index.mjs";
const browser = await chromium.launch({
  channel: process.env.VPLAYW_BROWSER || "msedge",
});
try {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  page.setDefaultTimeout(3500);
  const errors = [];
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error(e.message);
  });
  const user = { id: 1, name: "Admin", admin: true, avatar: "1", age: 18 };
  const libs = ["tv", "music", "photo", "movie"].map((kind, i) => ({
    kind,
    name: ["剧集", "音乐", "照片", "电影"][i],
    id: i + 1,
    roots: [],
  }));
  const scan = { running: false, count: 100, warnings: [] };
  const media = libs.flatMap(({ kind, id: lib }) =>
    Array.from({ length: 4 }, (_, i) => ({
      kind,
      lib,
      id: lib * 10 + i,
      title: lib === 1 ? "0" + (i + 4) : "示例 " + i,
      show: lib === 1 ? "示例剧集" : "",
      episode: i + 4,
      season: 1,
      path: "/media/test.mp4",
      ext: "mp4",
      codec: "h264",
      duration: lib === 1 ? 7200 : 2872,
      pos: i === 0 ? 1290 : 0,
      year: "2026",
      genre: "剧情,悬疑,历史,爱情,纪录,音乐,人文,喜剧",
      watched: false,
      updated: 100 - i,
      audio: [],
      subs: [],
      chapters: [{ start: 0, end: 60, title: "片头" }],
    })),
  );
  const plex = { enabled: false, token: "", includeVideo: false };
  let candidates = 0,
    refresh = false,
    failSearch = false;
  let releaseStart;
  const startGate = new Promise((resolve) => (releaseStart = resolve));
  await page.route("**/*", async (route) => {
    const r = route.request(),
      path = new URL(r.url()).pathname;
    if (path === "/" || path.startsWith("/assets/"))
      return route.fulfill({
        path: "frontend/dist" + (path === "/" ? "/index.html" : path),
      });
    if (path.startsWith("/asset/"))
      return route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 450"><rect width="300" height="450" fill="#475064"/><circle cx="180" cy="180" r="120" fill="#728198"/></svg>',
      });
    if (!path.startsWith("/api/")) return route.fulfill({ status: 204 });
    const body = r.postDataJSON() || {};
    let json = [];
    switch (path.slice(5)) {
      case "plexSettings":
        if (body.rotate) plex.token += "fixture";
        Object.assign(plex, body);
        json = plex;
        break;
      case "status":
        json = { authenticated: true };
        break;
      case "bootstrap":
        json = {
          user,
          users: [user, { id: 2, name: "Guest", age: 12 }],
          settings: { name: "Test", quality: "auto" },
          libs,
          items: media,
          lists: [],
          scan,
        };
        break;
      case "sync":
        json = { scan, count: 100 };
        break;
      case "item":
        json = {
          items: media.filter((x) => x.lib === Math.floor(body.id / 10)),
        };
        break;
      case "search":
      case "items": {
        if (body.limit === 50 && !body.q && body.include_facets === false) {
          const choices = Array.from({ length: 53 }, (_, i) => ({
            ...media[0],
            id: 100 + i,
          }));
          json = {
            items: choices.slice(body.offset, body.offset + 50),
            total: choices.length,
          };
          break;
        }
        if (failSearch && body.q)
          return route.fulfill({ status: 500, json: { error: "fixture" } });
        const items =
          body.q === "empty"
            ? []
            : media.filter((x) => !body.lib || body.lib === x.lib);
        json = { items, total: items.length, facets: items };
        break;
      }
      case "artworkCandidates":
        candidates++;
        break;
      case "start":
        await startGate;
        return route.fulfill({ status: 503, json: { error: "fixture" } });
      case "trickplay":
        return route.fulfill({ status: 503, json: { error: "fixture" } });
      case "diagnostics":
        refresh = body.refresh;
        await new Promise((resolve) => setTimeout(resolve, 260));
        json = { os: "Linux", ffmpeg: "7.1" };
        break;
      case "backups":
        await new Promise((resolve) => setTimeout(resolve, 300));
        break;
    }
    await route.fulfill({ json });
  });
  const el = (s) => page.locator(s).first();
  const click = (s) => el(s).click();
  const visible = (s) => el(s).waitFor();
  const go = async (hash) => page.evaluate((v) => (location.hash = v), hash);
  const resize = (width, height) => page.setViewportSize({ width, height });
  const rect = async (s) => {
    await visible(s);
    return el(s).boundingBox();
  };
  const fit = async () =>
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      page.url(),
    );
  const shot = async (name) => {
    if (process.env.VPLAYW_UI_SHOTS)
      await page.screenshot({ path: ".verify/ui-" + name + ".png" });
  };
  await page.goto("http://local.test/#/home");
  await visible(".hero");
  assert.equal(await el(".hero h1").textContent(), "示例剧集");
  await fit();
  await click('[aria-label="菜单"]');
  await visible(".navShade");
  await page.keyboard.press("Escape");
  await el(".navShade").waitFor({ state: "hidden" });
  const search = el(".search input");
  await search.fill("示例");
  await visible(".suggest span small");
  assert.ok((await rect(".suggest span")).width > 40);
  await shot("search");
  await page.keyboard.press("Escape");
  assert.equal(await search.inputValue(), "示例");
  await page.keyboard.press("Escape");
  assert.equal(await search.inputValue(), "");
  failSearch = true;
  await search.fill("示例");
  await visible(".suggest button:text('重试')");
  failSearch = false;
  await click(".suggest button:text('重试')");
  await visible(".suggest span");
  await search.fill("empty");
  await visible(".suggest p:text('没有匹配')");
  await go("#/settings");
  await visible(".sectionPicker");
  assert.ok(page.url().endsWith("settings/web/general"));
  const picker = el(".sectionPicker");
  assert.equal((await picker.boundingBox()).height, 42);
  assert.ok(
    await picker.evaluate(
      (node) =>
        getComputedStyle(node).appearance === "none" &&
        getComputedStyle(node).backgroundImage !== "none",
    ),
  );
  await picker.selectOption({ label: "设置 — 常规" });
  await click(".plexSettings button:text('生成只读 Token')");
  await click(".plexSettings input[role=switch]");
  await visible(".plexSettings input[role=switch]:checked");
  assert.ok(
    (await el(".plexSettings textarea").inputValue()).includes(
      'key: "fixture"',
    ),
  );
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= 390),
  );
  await click(".plexSettings button:text('重置只读 Token')");
  await click(".plexSettings button:text('确认重置')");
  await page.waitForFunction(() =>
    document
      .querySelector(".plexSettings textarea")
      .value.includes("fixturefixture"),
  );
  await el(".sectionPicker").selectOption({ label: "状态 — 警告" });
  await visible("p:text('未发现警告')");
  await go("#/lib/1");
  await visible(".grid article");
  await shot("library");
  await fit();
  assert.ok((await rect(".filters")).height < 48);
  assert.deepEqual(
    await el(".grid .quick").evaluate((e) => [
      getComputedStyle(e).opacity,
      getComputedStyle(e).pointerEvents,
    ]),
    ["1", "auto"],
  );
  for (const [label, count] of [
    ["紧凑", 3],
    ["宽松", 1],
    ["标准", 2],
  ]) {
    await el(".libTitle select").selectOption(label);
    assert.equal(
      await el(".grid").evaluate(
        (e) => getComputedStyle(e).gridTemplateColumns.split(" ").length,
      ),
      count,
    );
  }
  await click(".expandFilters");
  await visible(".genrePicker");
  await click(".expandFilters");
  await click(".grid .quick");
  const busy = el(".cinema .playerBusy");
  const idle = () => busy.waitFor({ state: "detached" });
  const checkBusy = async () => {
    await busy.waitFor();
    await page.waitForFunction(() => {
      const node = document.querySelector(".cinema .playerBusy");
      return node && getComputedStyle(node).opacity === "1";
    });
    assert.equal(
      await busy.evaluate((node) => getComputedStyle(node).pointerEvents),
      "none",
    );
  };
  await checkBusy();
  releaseStart();
  await visible(".cinema .playerError");
  await idle();
  await click(".playerError button:text('关闭')");
  await shot("video");
  assert.equal(await el(".timeReadout").textContent(), "21:30 / 02:00:00");
  for (const width of [390, 320, 768]) {
    await resize(width, 844);
    const line = await page
      .locator(".cinema .controls>button,.cinema .elapsed,.cinema .duration")
      .evaluateAll((els) =>
        els.map((el) => {
          const r = el.getBoundingClientRect();
          return [r.y + r.height / 2, r.left, r.right];
        }),
      );
    assert.ok(
      line.every(
        ([cy, left, right]) =>
          Math.abs(cy - line[0][0]) < 2 && left >= 0 && right <= width,
      ),
      JSON.stringify(line),
    );
  }
  await resize(390, 844);
  await el(".progressTrack").hover();
  await visible(".timeline output");
  await click('[aria-label="播放设置"]');
  await visible(".cinema .pop");
  await page.keyboard.press("Escape");
  assert.equal(
    await page.evaluate(() =>
      document.activeElement.getAttribute("aria-label"),
    ),
    "播放设置",
  );
  await click('[aria-label="章节"]');
  await visible(".chapterBar");
  await page.keyboard.press("Escape");
  assert.ok(
    await el('[aria-label="章节"]').evaluate(
      (node) => node === document.activeElement,
    ),
  );
  await idle();
  await el(".cinema video").dispatchEvent("waiting");
  await checkBusy();
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(
    await el(".playerSpinner").evaluate(
      (node) => getComputedStyle(node, "::before").animationName,
    ),
    "playerPulse",
  );
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await el(".cinema video").dispatchEvent("canplay");
  await idle();
  await el(".cinema video").dispatchEvent("seeking");
  await checkBusy();
  // Use a local video stream after the failed start fixture.
  await el(".cinema video").evaluate((video) => {
    const canvas = document.createElement("canvas");
    canvas.getContext("2d").fillRect(0, 0, 10, 10);
    video.srcObject = canvas.captureStream();
  });
  await idle();
  await el(".cinema video").dispatchEvent("seeking");
  await idle();
  await el(".cinema video").dispatchEvent("waiting");
  await checkBusy();
  await el(".cinema video").dispatchEvent("seeked");
  await idle();
  // Native text tracks live in a closed shadow tree. Check the compiled
  // rules against the real video and its current controls state.
  const expectCaptions = async (offset) => {
    const styles = await el(".cinema video").evaluate((video) => {
      const collect = (sheet) => [...sheet.cssRules].flatMap((rule) =>
        rule instanceof CSSLayerBlockRule ? collect(rule) : [rule],
      );
      const rules = [...document.styleSheets].flatMap(collect);
      const matching = (pseudo) => rules.filter((rule) =>
        rule.selectorText?.endsWith(pseudo) &&
        video.matches(rule.selectorText.slice(0, -pseudo.length)),
      );
      const cue = matching("::cue").find((rule) => rule.style.textShadow)?.style;
      const tracks = matching("::-webkit-media-text-track-container");
      return {
        color: cue?.color,
        background: cue?.backgroundColor,
        shadow: cue?.textShadow,
        radius: cue?.borderRadius,
        transforms: tracks.map((rule) => rule.style.transform),
        transition: tracks.find((rule) => rule.style.transition)?.style.transition,
      };
    });
    assert.equal(styles.color, "rgb(255, 255, 255)");
    assert.ok(["transparent", "rgba(0, 0, 0, 0)"].includes(styles.background));
    assert.ok(!styles.radius);
    assert.ok(styles.shadow.match(/rgb\(0, 0, 0\)/g)?.length >= 8);
    assert.equal(styles.transforms.at(-1), `translateY(${offset}px)`);
    assert.match(styles.transition, /transform 0\.32s/);
  };
  await expectCaptions(-76);
  const expectQuiet = async () => {
    await page.waitForTimeout(2500);
    assert.equal(await page.locator(".cinema.quiet").count(), 0);
    await el(".cinema.quiet").waitFor({ timeout: 1500 });
    await expectCaptions(-20);
    // A focusout fired after the fade must not wake the controls again.
    await page.waitForTimeout(500);
    assert.equal(
      await el(".cinema .controls").evaluate((node) => getComputedStyle(node).opacity),
      "0",
    );
    assert.equal(
      await el(".cinema").evaluate((node) => getComputedStyle(node).cursor),
      "none",
    );
  };
  await el(".cinema video").dispatchEvent("waiting");
  await checkBusy();
  await click('.cinema [aria-label="播放"]');
  await visible('.cinema [aria-label="暂停"]');
  await idle();
  await expectQuiet();
  await page.mouse.move(30, 40);
  await visible(".cinema:not(.quiet)");
  await click('[aria-label="全屏"]');
  await visible(".cinema:fullscreen");
  await expectQuiet();
  await page.keyboard.press("Shift");
  await visible(".cinema:not(.quiet)");
  await page.keyboard.press("Tab");
  await visible(".cinema:not(.quiet) :focus-visible");
  await page.waitForTimeout(3300);
  assert.equal(
    await page.locator(".cinema:not(.quiet) :focus-visible").count(),
    1,
  );
  await page.evaluate(() => document.exitFullscreen());
  await el(".cinema").evaluate((node) => {
    node.requestFullscreen = () => Promise.reject(new Error("fixture"));
  });
  await click('[aria-label="全屏"]');
  await visible(".notice:text('无法切换全屏')");
  const track = await rect(".cinema .progressTrack");
  const moveTo = (x) =>
    page.mouse.move(Math.round(track.x + x), track.y + track.height / 2);
  const previewTime = () =>
    el(".timeline output").evaluate((node) => node.lastChild.textContent);
  await moveTo(track.width - 16);
  await visible(".timeline output");
  const hovered = await previewTime();
  await page.mouse.down();
  try {
    assert.equal(await el(".cinema .elapsed").textContent(), hovered);
    assert.equal(await previewTime(), hovered);
    for (const x of [1, track.width / 2, track.width - 16, track.width - 1]) {
      await moveTo(x);
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(resolve)),
      );
      assert.equal(
        await previewTime(),
        await el(".cinema .elapsed").textContent(),
      );
    }
  } finally {
    await page.mouse.up();
  }
  console.log("PASS timeline hover, click and drag");
  await click(".playing button");
  await go("#/lib/2");
  await visible(".grid .music");
  await page.waitForFunction(() => {
    const first = document.querySelector(".grid .poster");
    return (
      Math.abs(
        parseFloat(
          getComputedStyle(document.querySelector(".grid")).gridAutoRows,
        ) -
          first.getBoundingClientRect().width -
          78,
      ) <= 1
    );
  });
  await click(".grid .quick");
  await visible(".mini .playerError");
  await click(".playerError button:text('关闭')");
  await shot("mini");
  assert.ok((await rect(".mini>img")).x < (await rect(".mini .playing")).x);
  assert.ok(
    (await rect(".mini .timeline")).y > (await rect(".mini .playing")).y,
  );
  assert.ok((await rect(".mini .timeline")).width > 240);
  await click(".miniVolume");
  await visible("#mini-volume input");
  await page.keyboard.press("Escape");
  await click(".mini .playing button");
  console.log(
    "PASS mobile search, navigation, settings, density, touch, timeline and music",
  );
  await resize(1440, 900);
  await go("#/settings/web/quality");
  const hdr = el('label:has-text("原画直传 HDR") input[name="hdrDirect"]');
  assert.equal(await hdr.isChecked(), false);
  for (const enabled of [true, false]) {
    await hdr.click();
    assert.equal(await hdr.isChecked(), enabled);
    await click("button:text('保存修改')");
    assert.equal(
      await page.evaluate(() => JSON.parse(localStorage.getItem("vp.web")).hdrDirect),
      enabled,
    );
  }
  console.log("PASS mouse idle, fullscreen, keyboard focus and HDR preference");
  await go("#/settings/" + encodeURIComponent("管理 — 故障排除"));
  await visible(".diag.skeleton");
  await visible("dd:text('Linux')");
  assert.equal(refresh, false);
  await click("button:text('重新检测')");
  await visible("dd:text('Linux')");
  assert.equal(refresh, true);
  await shot("settings");
  const aside = await rect("aside");
  assert.equal(aside.y + aside.height, 900);
  const last = await rect("aside button:text('故障排除')");
  assert.ok(last.y + last.height <= 900, JSON.stringify(last));
  await click(".identity");
  await visible(".popup img.avatar");
  assert.equal(
    await el(".popup img.avatar").getAttribute("src"),
    await el(".identity img").getAttribute("src"),
  );
  await resize(768, 900);
  await page.waitForFunction(
    () =>
      document.querySelector(".popup")?.getBoundingClientRect().right <=
      innerWidth,
  );
  await page.keyboard.press("Escape");
  await resize(1440, 900);
  await go("#/lib/1");
  await visible(".genrePicker");
  await click(".genrePicker");
  await el(".popup input").fill("剧情");
  assert.equal(await page.locator(".popup button").count(), 2);
  await click(".popup button:text('剧情')");
  await visible(".grid article");
  await el(".grid article").hover();
  await click(".grid .cardMenu");
  await click(".popup button:text('编辑资料')");
  await visible(".editor");
  assert.equal(candidates, 0);
  await shot("editor");
  const lock = await rect(".field.long button");
  assert.equal(lock.height, 28);
  assert.equal(lock.width, 28);
  assert.equal(
    await el(".fieldGrid").evaluate(
      (e) => getComputedStyle(e).gridTemplateColumns.split(" ").length,
    ),
    2,
  );
  await click(".editor nav button:text('背景')");
  await visible(".frameControls input");
  await click(".editor nav button:text('常规')");
  assert.equal(candidates, 1);
  await el(".field input").fill("draft");
  await page.keyboard.press("Escape");
  await visible(".discard");
  await click(".discard button:text('放弃')");
  assert.ok(
    await page.evaluate(() =>
      document.activeElement.classList.contains("cardMenu"),
    ),
  );
  await click(".grid .caption");
  await visible(".mediaInfo");
  await click(".addTo");
  await click(".popup button:text('新建播放列表')");
  await visible(".drawer[aria-modal=true] .choice img");
  assert.equal(await page.locator(".drawer .choice").count(), 50);
  await click(".drawer .choice input");
  await click(".drawer button:text('下一页')");
  await visible(".drawer span:text('51–53')");
  assert.equal(await page.locator(".drawer .choice").count(), 3);
  await click(".drawer button:text('上一页')");
  await visible(".drawer .choice input:checked");
  await el(".drawer input[type=search]").fill("empty");
  await visible(".drawer p:text('没有匹配的媒体')");
  await page.keyboard.press("Escape");
  await el(".drawer").waitFor({ state: "hidden" });
  await go("#/settings/user/family");
  await click(".member button:text('Guest')");
  assert.ok(
    await el(
      ".member:has(button:text('Guest')) input[name=password]",
    ).isVisible(),
  );
  await go("#/profile");
  await visible(".historyRow img");
  assert.equal(await page.locator("aside .active").count(), 0);
  await go("#/settings/manage/backup");
  await visible("div:text('正在获取备份')");
  await visible("small:text('暂无备份')");
  await el(".backupFile input").setInputFiles({
    name: "test.db",
    mimeType: "application/octet-stream",
    buffer: Buffer.from("fixture"),
  });
  assert.ok(await el('[aria-label="导入方式"]').isDisabled());
  assert.equal(await el('[aria-label="导入方式"]').inputValue(), "replace");
  assert.deepEqual(errors, []);
  console.log(
    "PASS desktop sidebar, diagnostics, avatar, genre, editor, list drawer and backup",
  );
} finally {
  await browser.close();
}
