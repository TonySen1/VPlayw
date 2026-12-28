import assert from "node:assert/strict";
import { chromium } from "../.verify/node_modules/playwright-core/index.mjs";
export async function verify(base, admin, sample) {
  const browser = await chromium.launch({
    channel: process.env.VPLAYW_BROWSER || "chrome",
    headless: true,
  });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    page.setDefaultTimeout(12000);
    await page.goto(base);
    await page.locator("[name=name]").fill(admin.name);
    await page.locator("[name=password]").fill(admin.password);
    await page.getByText("登录", { exact: true }).click();
    for (const label of ["继续观看", "下一集", "最近添加"])
      await page.getByRole("heading", { name: label, exact: true }).waitFor();
    const continuing = page.locator("section").filter({
      has: page.getByRole("heading", { name: "继续观看", exact: true }),
    });
    assert.equal(await continuing.locator("article").count(), 1);
    assert.equal(await continuing.locator(".tv").count(), 0);
    console.log("PASS 4 second episode excluded from Continue Watching");
    const button = (name) =>
      page.getByRole("button", { name, exact: true }).first();
    await button("服务器设置").click();
    await page.getByRole("heading", { name: "VPlayw Web — 常规" }).waitFor();
    const check = page.locator(".inlineSetting span").first();
    assert(
      await check.evaluate((el) => {
        const box = el.querySelector("input").getBoundingClientRect(),
          range = document.createRange();
        range.selectNodeContents(el.lastChild);
        const label = range.getBoundingClientRect();
        return box.right <= label.left && Math.abs(box.top - label.top) < 6;
      }),
    );
    await page.locator("[name=time]").selectOption("12");
    await button("保存修改").click();
    assert.equal(
      await page.evaluate(
        () => JSON.parse(localStorage.getItem("vp.web")).time,
      ),
      "12",
    );
    await button("播放器").click();
    await page.locator("[name=subtitleLanguage]").selectOption("zh");
    await button("保存修改").click();
    const demo = await page.evaluate(async () => {
      const post = async (op, data) =>
        (
          await fetch("/api/" + op, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(data),
          })
        ).json();
      const film = (await post("catalog", {})).items.find(
        (x) => x.kind === "movie",
      );
      return post("start", { id: film.id, quality: "original", offset: 8 });
    });
    assert.equal(demo.mode, "Direct Stream");
    await button("面板").click();
    const sessionCard = page.locator(".sessionCard").first();
    await sessionCard.getByText("Direct Stream", { exact: true }).waitFor();
    assert.match(
      await sessionCard.locator(".device").innerText(),
      /Chrome · (Windows|Linux|macOS)/,
    );
    assert.match(
      await sessionCard.locator(".device").getAttribute("title"),
      /Mozilla/,
    );
    await sessionCard.locator("progress").waitFor();
    await page.waitForFunction(
      () => document.querySelector(".sessionPoster")?.naturalWidth > 0,
    );
    assert(
      await sessionCard
        .locator("img")
        .evaluate(
          (el) =>
            el.width === 48 && el.height === 72 && el.src.includes("/cover?v="),
        ),
    );
    console.log("PASS authenticated activity poster 48x72");
    await page.screenshot({ path: ".verify/activity.png" });
    await button("终止播放").click();
    await sessionCard.waitFor({ state: "hidden" });
    console.log("PASS readable activity card and Direct Stream mode");
    await button("转码器").click();
    await button("显示高级选项").click();
    await page.screenshot({ path: ".verify/settings.png" });
    await page.locator('[name="timeout"]').waitFor();
    await button("故障排除").click();
    assert(
      await button("重建全库元数据").evaluate((el) => {
        const s = getComputedStyle(el);
        return (
          parseFloat(s.borderTopWidth) > 0 &&
          s.backgroundColor !== "rgba(0, 0, 0, 0)"
        );
      }),
    );
    await page.getByText(/FFmpeg \d/).waitFor();
    await button("服务器设置").click();
    async function geometry(title, drawer) {
      const bar = await page.locator("header").boundingBox();
      const heading = page
        .getByRole("heading", { name: title, exact: true })
        .first();
      await heading.waitFor();
      const box = await heading.boundingBox();
      assert(box.y >= bar.y + bar.height);
      if (drawer) {
        const btn = page.locator(".drawer .exit");
        const b = await btn.boundingBox();
        assert(b.y >= bar.y + bar.height);
        assert(Math.abs(box.y + box.height / 2 - b.y - b.height / 2) < 2);
        assert(
          await btn.evaluate((el) => {
            const r = el.getBoundingClientRect();
            return el.contains(
              document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
            );
          }),
        );
      }
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
    }
    for (const [entry, title] of [
      ["查看用户资料", "用户资料"],
      ["键盘快捷键", "键盘快捷键"],
      ["切换用户", "家庭成员"],
    ]) {
      await button("用户菜单").click();
      if (entry === "查看用户资料")
        await page.screenshot({ path: ".verify/user.png" });
      await page.locator(".popup").getByText(entry, { exact: true }).click();
      if (entry === "查看用户资料") {
        await geometry(title, false);
        await page
          .locator(".profilePage input[type=file]")
          .setInputFiles(sample);
        await page.waitForFunction(
          () =>
            document.querySelector(".profilePage img.avatar")?.naturalWidth ===
              256 &&
            document.querySelector("header img.avatar")?.naturalWidth === 256,
        );
        await page.locator(".toast").waitFor({ state: "hidden" });
        await page.screenshot({ path: ".verify/profile.png" });
        await page.setViewportSize({ width: 390, height: 844 });
        await geometry(title, false);
        await page.screenshot({ path: ".verify/profile-mobile.png" });
        await button("移除头像").click();
        await page.locator(".profilePage b.avatar").waitFor();
        await page.setViewportSize({ width: 1280, height: 720 });
        await button("服务器设置").click();
        await page
          .getByRole("heading", { name: "VPlayw Web — 常规" })
          .waitFor();
        await button("服务器设置").click();
        continue;
      }
      await page
        .locator(".drawer")
        .getByRole("heading", { name: title, exact: true })
        .first()
        .waitFor();
      if (entry === "切换用户") {
        for (const [name, password] of [
          ["Viewer", "5726"],
          [admin.name, admin.password],
        ]) {
          await page
            .locator(".drawer")
            .getByRole("button", { name: new RegExp("^" + name) })
            .click();
          await page.locator(".drawer [name=password]").first().fill(password);
          await page
            .locator(".drawer")
            .getByRole("button", { name: "切换用户", exact: true })
            .click();
          await page.waitForFunction(
            (expected) =>
              document.querySelector("header .identity")?.title === expected,
            name,
          );
          if (name === "Viewer") {
            await button("用户菜单").click();
            await page
              .locator(".popup")
              .getByText(entry, { exact: true })
              .click();
          }
        }
      } else await page.keyboard.press("Escape");
    }
    await page.getByRole("button", { name: "tv", exact: true }).first().click();
    await page.locator(".libTitle .more").click();
    await page.locator(".popup").getByText("编辑库设置").click();
    await geometry("库设置", true);
    await page.screenshot({ path: ".verify/drawer.png" });
    await page.setViewportSize({ width: 390, height: 844 });
    await geometry("库设置", true);
    await page.screenshot({ path: ".verify/drawer-mobile.png" });
    await page.locator(".drawer .exit").click();
    await page.setViewportSize({ width: 1280, height: 720 });
    console.log(
      "PASS profile avatar upload/removal and desktop/mobile drawer geometry",
    );
    await button("推荐").click();
    await page.locator("main .rail").first().waitFor();
    await page.locator(".libTitle").getByText("合集", { exact: true }).click();
    await page.locator(".collectionGrid").waitFor();
    await button("资料库").click();
    await page.getByText("2 集 · 1 未看").waitFor();
    await page.waitForFunction(
      (n) => document.querySelectorAll(".grid article").length === n,
      1,
    );
    const tile = page.locator(".grid article").first();
    await tile.locator(".caption").click();
    await page
      .locator(".detail")
      .getByText(/S01E02/)
      .waitFor();
    assert(
      await page.evaluate(
        () =>
          document.querySelector(".seasonBar").getBoundingClientRect().right >
            0 &&
          document.querySelector(".rail").getBoundingClientRect().bottom <=
            document.querySelector(".cast").getBoundingClientRect().top,
      ),
    );
    await page
      .locator(".currentEpisode .episodeTag")
      .filter({ hasText: "第 2 集" })
      .first()
      .waitFor();
    assert.match(
      await page.locator(".currentEpisode small").innerText(),
      /^S01E02 · 00:0\d$/,
    );
    const detailUrl = page.url();
    assert.match(detailUrl, /#\/item\/\d+/);
    await page.reload();
    await page
      .locator(".detail")
      .getByText(/S01E02/)
      .waitFor();
    assert.equal(page.url(), detailUrl);
    await page.goBack();
    await page.locator(".grid .count").waitFor();
    assert.match(page.url(), /#\/lib\/\d+/);
    await page.goForward();
    await page.locator(".detail").waitFor();
    await button("返回").click();
    await tile.hover();
    let writes = 0;
    page.on("request", (r) => {
      if (r.url().endsWith("/api/series")) writes++;
    });
    for (const [label, count] of [
      ["标为已看", 0],
      ["标为未看", 2],
    ]) {
      await tile.hover();
      await tile.locator(".cardMenu").click();
      await button(label).click();
      await tile
        .getByText("2 集 · " + count + " 未看", { exact: true })
        .waitFor();
    }
    assert.equal(writes, 2);
    console.log(
      "PASS hash reload/back/forward and single-request whole series updates",
    );
    console.log(
      "PASS inline checkbox, secondary button and smart episode before cast",
    );
    await tile.hover();
    await page.screenshot({ path: ".verify/library.png" });
    const boxes = await Promise.all(
      [".count", ".quick", ".cardMenu"].map((s) =>
        tile.locator(s).boundingBox(),
      ),
    );
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < i; j++) {
        const a = boxes[i],
          b = boxes[j];
        assert(
          a.y + a.height <= b.y ||
            b.y + b.height <= a.y ||
            a.x + a.width <= b.x ||
            b.x + b.width <= a.x,
        );
      }
    const before = await tile.locator("img").getAttribute("src");
    await tile.locator(".cardMenu").click();
    await page.getByText("编辑资料 / 更换封面背景").click();
    await page.getByRole("dialog").getByText("海报", { exact: true }).click();
    await page.getByText("folder.jpg", { exact: true }).waitFor();
    await page.getByText("LANDSCAPE.WebP", { exact: true }).click();
    await page.locator(".editor img.cover[src*='/local/']").waitFor();
    await page.getByRole("dialog").getByText("保存修改").click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    assert.notEqual(await tile.locator("img").getAttribute("src"), before);
    assert(
      await page.evaluate(async () => {
        const cat = await (
          await fetch("/api/catalog", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "{}",
          })
        ).json();
        const eps = cat.items.filter((x) => x.kind === "tv");
        return eps.every(
          (x) => x.customCover && x.customCover === eps[0].customCover,
        );
      }),
    );
    console.log("PASS local candidate preview and whole-series poster");
    await page.getByLabel("剧集视图").selectOption("episode");
    await page.waitForFunction(
      (n) => document.querySelectorAll(".grid article").length === n,
      2,
    );
    await page.getByLabel("分辨率", { exact: true }).selectOption("4K");
    await page.waitForFunction(
      (n) => document.querySelectorAll(".grid article").length === n,
      0,
    );
    await page
      .getByLabel("分辨率", { exact: true })
      .selectOption("720p 及以下");
    await page.getByLabel("年份", { exact: true }).selectOption({ index: 1 });
    await page.waitForFunction(
      (n) => document.querySelectorAll(".grid article").length === n,
      2,
    );
    await button("重置筛选").click();
    await button("多选").click();
    await tile.locator(".poster").click();
    await page.getByText("已选 1 项").waitFor();
    await button("全选当前").click();
    await page.getByText("已选 2 项").waitFor();
    await page.screenshot({ path: ".verify/selection.png" });
    const batch = page.locator(".selectionBar");
    for (const watched of [true, false]) {
      const saved = page.waitForResponse((r) =>
        r.url().endsWith("/api/progress"),
      );
      await batch
        .getByText(watched ? "标为已看" : "标为未看", { exact: true })
        .click();
      const result = await saved;
      assert.equal(result.request().postDataJSON().ids.length, 2);
      assert.equal(result.status(), 200);
      await page.waitForFunction(
        (n) => document.querySelectorAll(".grid .seen").length === n,
        watched ? 2 : 0,
      );
    }
    for (let i = 0; i < 2; i++) {
      const saved = page.waitForResponse((r) => r.url().endsWith("/api/list"));
      await batch
        .locator("select")
        .selectOption({ label: "合集 · collection" });
      assert.equal((await saved).status(), 200);
    }
    const ids = await page.evaluate(
      async () =>
        (
          await (
            await fetch("/api/catalog", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: "{}",
            })
          ).json()
        ).lists.find((x) => x.kind === "collection").items,
    );
    assert.equal(ids.length, 3);
    assert.equal(new Set(ids).size, 3);
    await batch.getByRole("button", { name: "新建播放列表" }).click();
    const drawer = page.locator(".drawer");
    await drawer.getByText("新建播放列表", { exact: true }).waitFor();
    assert.equal(await drawer.locator("input:checked").count(), 2);
    await drawer.locator(".exit").click();
    await batch.getByRole("button", { name: "新建合集" }).click();
    await drawer.getByText("新建合集", { exact: true }).waitFor();
    assert.equal(await drawer.locator("input:checked").count(), 2);
    await drawer.locator("[name=name]").fill("批量建集验证");
    const created = page.waitForResponse((r) => r.url().endsWith("/api/list"));
    await drawer.getByText("保存 2 项", { exact: true }).click();
    assert.equal((await created).status(), 200);
    await drawer.waitFor({ state: "hidden" });
    console.log("PASS prefilled collection and playlist drawers");
    await button("退出多选").click();
    console.log("PASS resolution/year, batch progress and list append dedup");
    const search = page.getByPlaceholder("搜索片名、演员、专辑…");
    await search.focus();
    await page.waitForFunction(() =>
      getComputedStyle(document.querySelector(".search")).boxShadow.includes(
        "3px",
      ),
    );
    assert(
      await search.evaluate(
        (el) =>
          getComputedStyle(el).outlineStyle === "none" &&
          getComputedStyle(el).boxShadow === "none",
      ),
    );
    await page.mouse.move(3, 3);
    const libraryUrl = page.url();
    await search.fill("明朝");
    await page.getByRole("option", { name: /明朝/ }).waitFor();
    assert.equal(page.url(), libraryUrl);
    await page.waitForFunction(
      (n) => document.querySelectorAll(".grid article").length === n,
      2,
    );
    await search.press("Escape");
    await page.locator(".suggest").waitFor({ state: "hidden" });
    await search.focus();
    await search.press("ArrowDown");
    await search.press("Enter");
    await page
      .locator(".detail")
      .getByText(/S01E01/)
      .waitFor();
    await page.goBack();
    await search.fill("明朝");
    await search.press("Enter");
    await page.waitForURL(/#\/search/);
    console.log("PASS instant search and keyboard selection");
    await page.waitForFunction(
      (n) => document.querySelectorAll(".grid article").length === n,
      1,
    );
    await page.getByLabel("剧集视图").selectOption("episode");
    await page.waitForFunction(
      (n) => document.querySelectorAll(".grid article").length === n,
      2,
    );
    assert.match(await tile.locator("small").innerText(), /明朝 · S01E0/);
    assert.equal(
      await tile
        .locator(".quick")
        .evaluate((el) => getComputedStyle(el).pointerEvents),
      "none",
    );
    await search.fill("星际");
    await page.locator(".allHits").click();
    await page.waitForFunction(
      () => document.querySelectorAll(".grid article").length === 1,
    );
    await page.waitForFunction(
      (n) => document.querySelectorAll(".grid article").length === n,
      1,
    );
    await tile.hover();
    const img = tile.locator("img");
    const old = await img.getAttribute("src");
    await tile.locator(".cardMenu").click();
    await page.getByText("编辑资料 / 更换封面背景").click();
    const editor = page.getByRole("dialog");
    await editor.waitFor();
    for (const width of [390, 768, 1024, 1280]) {
      await page.setViewportSize({ width, height: 720 });
      assert(await editor.evaluate((el) => el.scrollWidth <= el.clientWidth));
    }
    await page.screenshot({ path: ".verify/editor.png" });
    await editor.getByLabel("标题", { exact: true }).fill("星际 · 导演版");
    await editor.getByText("海报", { exact: true }).click();
    await editor.locator("input[type=file]").setInputFiles(sample);
    await editor.locator('img[src^="data:"]').waitFor();
    await editor.getByText("保存修改").click();
    await editor.waitFor({ state: "hidden" });
    await page.getByText("星际 · 导演版", { exact: true }).first().waitFor();
    assert.notEqual(await img.getAttribute("src"), old);
    await page.waitForFunction(
      () => document.querySelector(".grid img")?.naturalWidth > 0,
    );
    console.log(
      "PASS settings, user menu, shortcuts, tabs, control geometry, editor and poster upload",
    );
    await page.locator(".poster").click({ position: { x: 18, y: 55 } });
    await page.locator(".detail .gold").first().waitFor();
    assert.equal(await page.locator(".cast .credit").count(), 12);
    await page.locator(".cast .credit").first().click();
    await page.waitForURL(/search\?q=Test&lib=/);
    await page.waitForFunction(
      () => document.querySelectorAll(".grid article").length === 1,
    );
    await page.goBack();
    await page.locator(".detail .gold").waitFor();
    console.log("PASS actor search scoped to library");
    for (const width of [390, 768, 1024, 1280]) {
      await page.setViewportSize({ width, height: 720 });
      assert(
        await page
          .locator(".detail .gold")
          .first()
          .evaluate((el) => {
            const rect = el.getBoundingClientRect();
            return (
              rect.top >=
                document.querySelector("header").getBoundingClientRect()
                  .bottom && rect.bottom <= innerHeight
            );
          }),
      );
    }
    await page.screenshot({ path: ".verify/detail.png" });
    console.log(
      "PASS profile wrench, search focus, TV grouping, first-screen actions",
    );
    await page.locator(".detail .gold").click();
    await page.waitForFunction(
      () => document.querySelector("video")?.currentTime > 8.1,
    );
    await page.locator(".timeline input").hover();
    await page.locator(".timeline output").waitFor();
    assert.match(await page.locator(".timeline output").innerText(), /\d+:\d+/);
    await button("暂停").click();
    await button("快退 10 秒").click();
    await page.getByText("-10s", { exact: true }).waitFor();
    await button("快进 30 秒").click();
    assert(await page.locator("video").evaluate((v) => v.currentTime >= 29));
    await button("快退 10 秒").click();
    await button("快退 10 秒").click();
    await button("播放").click();
    console.log("PASS progress tooltip, skip buttons and OSD");
    await page.getByLabel("播放设置").click();
    assert.equal(
      await page.locator('.pop option[value="original"]').innerText(),
      "原画质（自动直传/转码）",
    );
    const selectSub = page
      .locator(".pop select")
      .filter({ hasText: "Alien.zh-Hans.srt" });
    const foreign = selectSub
      .locator("option")
      .filter({ hasText: "Alien.zh-Hans.srt" });
    assert.match(await selectSub.locator("option:checked").innerText(), /zh/i);
    console.log("PASS preferred Chinese subtitle auto-selected");
    await selectSub.selectOption(await foreign.getAttribute("value"));
    await page.waitForFunction(
      () => document.querySelector("track")?.track.cues?.length > 0,
    );
    const times = () =>
      page.evaluate(() => {
        const cue = document.querySelector("track").track.cues[0];
        return [cue.startTime, cue.endTime];
      });
    const initial = await times();
    await button("+0.5s").click();
    assert.deepEqual(
      await times(),
      initial.map((x) => x + 0.5),
    );
    await button("归零").click();
    assert.deepEqual(await times(), initial);
    await page.getByLabel("字幕字号").selectOption("大");
    await page.locator("video.cue大").waitFor();
    console.log("PASS external VTT cue shift, reset and size");
    await page.locator('.pop .mode[data-mode="Direct Play"]').waitFor();
    await page.locator(".localSub input").setInputFiles({
      name: "local.srt",
      mimeType: "application/x-subrip",
      buffer: Buffer.from("1\n00:00:01,000 --> 00:00:27,000\nLocal only\n"),
    });
    await page.waitForFunction(
      () =>
        document.querySelector("track")?.src.startsWith("blob:") &&
        document.querySelector("track")?.track.cues?.[0]?.text === "Local only",
    );
    await button("+0.5s").click();
    assert.deepEqual(await times(), [1.5, 27.5]);
    await button("归零").click();
    await page.screenshot({ path: ".verify/local-subtitle.png" });
    console.log("PASS local SRT Blob track and cue shift");
    await page.getByLabel("画质").selectOption("720p");
    await page.waitForFunction(
      () => {
        const v = document.querySelector("video");
        return v?.src.startsWith("blob:") && v.currentTime > 0.2 && !v.paused;
      },
      null,
      { timeout: 26000 },
    );
    const session = async () =>
      await page.evaluate(async () => {
        const r = await fetch("/api/activity", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        });
        return (await r.json()).find((x) => x.mode === "HLS")?.sid;
      });
    const sid = await session();
    assert(sid);
    await page.getByLabel("播放速度").selectOption("1.5");
    await page.getByLabel("暂停", { exact: true }).click();
    await page.getByLabel("播放", { exact: true }).click();
    await page.waitForFunction(() => {
      const v = document.querySelector("video");
      return v?.currentTime > 0.1 && !v.paused;
    });
    assert.equal(await session(), sid);
    assert.equal(
      await page.locator("video").evaluate((v) => v.playbackRate),
      1.5,
    );
    console.log(
      "PASS grouped TV, episode view, speed and unchanged HLS session",
    );
    await page.getByLabel("停止播放").click();
    await page
      .getByRole("button", { name: "photo", exact: true })
      .first()
      .click();
    await page
      .locator(".grid .poster")
      .first()
      .click({ position: { x: 18, y: 55 } });
    await page.waitForFunction(
      () => document.querySelector(".light")?.naturalWidth === 480,
    );
    await button("1:1 原图").click();
    await page.locator(".original .light").click();
    await button("1:1 原图").waitFor();
    await page.getByLabel("停止播放").click();
    await page
      .getByRole("button", { name: "music", exact: true })
      .first()
      .click();
    await page
      .locator(".grid .poster")
      .first()
      .click({ position: { x: 18, y: 55 } });
    await page.waitForFunction(
      () => document.querySelector(".mini video")?.currentTime > 0,
    );
    await page.getByLabel("停止播放").click();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByLabel("菜单", { exact: true }).click();
    await page.getByRole("button", { name: "playlist", exact: true }).click();
    await page.locator(".grid article").first().waitFor();
    await page.waitForFunction(
      (n) => document.querySelectorAll(".grid article").length === n,
      2,
    );
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    assert.deepEqual(errors, []);
    console.log("PASS zero console and page errors");
    console.log(
      "PASS browser home rows, search, resume, subtitles, HLS switch and pause, photo, music, mobile playlist",
    );
  } finally {
    await browser.close();
  }
}
