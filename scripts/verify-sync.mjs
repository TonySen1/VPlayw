// Run after building frontend. All requests stay in the browser fixture.
import assert from "node:assert/strict";
import { chromium } from "../.verify/node_modules/playwright-core/index.mjs";

const browser = await chromium.launch({
  channel: process.env.VPLAYW_BROWSER || "chrome",
});
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  page.on("pageerror", (e) => console.error(e.message));
  let running = false,
    count = 800,
    finished = 0,
    loads = 0;
  let hold, release;
  const user = { id: 1, name: "Admin", admin: true };
  await page.route("**/*", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/" || path.startsWith("/assets/"))
      return route.fulfill({
        path: "frontend/dist" + (path === "/" ? "/index.html" : path),
      });
    if (!path.startsWith("/api/")) return route.fulfill({ status: 204 });
    const scan = { running, finished, count, warnings: [] };
    let json = [];
    switch (path) {
      case "/api/scan":
        running = true;
        json = { ok: true };
        break;
      case "/api/item": {
        await hold;
        json = {
          items: [
            {
              id: 333,
              lib: 1,
              title: "Detail v" + finished,
              kind: "movie",
              audio: [],
              subs: [],
              duration: 600,
            },
          ],
        };
        break;
      }
      case "/api/status":
        json = { authenticated: true };
        break;
      case "/api/bootstrap":
        loads++;
        json = {
          user,
          users: [user],
          settings: { name: "Test" },
          libs: [{ id: 1, name: "Test", kind: "movie", roots: [] }],
          items: [],
          lists: [],
          scan,
        };
        break;
      case "/api/sync":
        json = { scan, count };
        break;
      case "/api/items": {
        const { offset, limit } = request.postDataJSON();
        if (offset > 0) await hold;
        const items = Array.from(
          { length: Math.min(limit, count - offset) },
          (_, i) => ({
            id: offset + i + 1,
            lib: 1,
            title: "Movie " + (offset + i + 1) + " v" + finished,
            kind: "movie",
            year: 2025,
            genre: "Drama",
            duration: 600,
          }),
        );
        json = { items, total: count, facets: [] };
        break;
      }
    }
    await route.fulfill({ json });
  });
  await page.addInitScript(() => {
    const interval = window.setInterval;
    window.setInterval = (fn, ms, ...args) => {
      if (ms === 2000 || ms === 10000) {
        window.poll = fn;
        return -1;
      }
      return interval(fn, ms, ...args);
    };
  });
  count = 0;
  running = true;
  await page.goto("http://local.test/#/lib/1");
  await page
    .locator('p[role="status"]')
    .filter({ hasText: "正在扫描媒体" })
    .waitFor();
  for (const width of [390, 1493]) {
    await page.setViewportSize({ width, height: 900 });
    const title = page.locator(".libTitle");
    assert.equal(await title.locator("small").count(), 0);
    const row = await title.locator(".actions").boundingBox();
    const control = await title.locator("select").boundingBox();
    assert.ok(
      Math.abs(row.y + row.height / 2 - control.y - control.height / 2) < 2,
    );
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  count = 800;
  await page.evaluate(() => window.poll());
  await page.locator(".grid .poster").first().waitFor();
  assert.equal(loads, 1);
  running = false;
  loads = 0;
  await page.reload();
  const poster = page.locator(".grid .poster").first();
  await poster.waitFor();
  await page.locator(".libRow .more").evaluate((el) => el.click());
  await page.locator(".popup button").first().click();
  await page.locator(".pulse b").waitFor();
  await page.evaluate(() => window.scrollTo(0, 24000));
  await page.waitForFunction(() =>
    document
      .elementFromPoint(innerWidth * 0.6, innerHeight * 0.5)
      ?.closest(".grid article"),
  );
  const y = await page.evaluate(() => scrollY);
  assert.equal(y, 24000);
  const poll = () => page.evaluate(() => window.poll());
  await poll();
  count++;
  await poll();
  assert.equal(loads, 1);
  await page.evaluate(() => {
    window.focused = document
      .elementFromPoint(innerWidth * 0.6, innerHeight * 0.5)
      .closest("article")
      .querySelector(".poster");
    window.focused.focus({ preventScroll: true });
  });
  hold = new Promise((resolve) => {
    release = resolve;
  });
  running = false;
  finished++;
  const pending = page.waitForRequest(
    (r) => r.url().endsWith("/items") && r.postDataJSON().offset > 0,
  );
  await poll();
  await pending;
  async function checkGrid() {
    assert.deepEqual(
      await page.evaluate(() => [
        scrollY,
        document.activeElement === window.focused,
        window.focused.isConnected,
      ]),
      [y, true, true],
    );
  }
  await checkGrid();
  release();
  await page.locator('.grid img[alt$="v1"]').first().waitFor();
  await checkGrid();
  assert.equal(loads, 2);
  await page.evaluate(() =>
    window.focused.closest("article").querySelector(".cardMenu").click(),
  );
  await page.locator(".popup button").first().click();
  const field = page.locator(".field input").first();
  await field.fill("Draft");
  await field.evaluate((el) => el.setSelectionRange(1, 3));
  finished++;
  await poll();
  await page
    .locator('.grid img[alt$="v2"]')
    .first()
    .waitFor({ state: "attached" });
  assert.deepEqual(
    await field.evaluate((el) => [
      el.value,
      el.selectionStart,
      el.selectionEnd,
      document.activeElement === el,
    ]),
    ["Draft", 1, 3, true],
  );
  assert.equal(loads, 3);
  await page.keyboard.press("Escape");
  await page.evaluate(() => (location.hash = "#/item/333"));
  const heading = page.locator(".detail h1");
  await heading.waitFor();
  const action = page.locator(".detail .actions button").first();
  await action.focus();
  hold = new Promise((resolve) => {
    release = resolve;
  });
  const item = page.waitForRequest("**/api/item");
  finished++;
  await poll();
  await item;
  assert.equal(await heading.textContent(), "Detail v2");
  release();
  await page.getByText("Detail v3", { exact: true }).waitFor();
  assert.ok(await action.evaluate((el) => document.activeElement === el));
  console.log(
    "PASS detail focus, manual scan, coalescing, delayed paging, scroll, focus, editor selection and same-count update",
  );
} finally {
  await browser.close();
}
