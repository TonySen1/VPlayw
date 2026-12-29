import assert from "node:assert/strict";
import test from "node:test";
import { resolve, settingsLinks, settingsHash } from "../src/routes.ts";

test("settings links round trip with legacy names and respect admin visibility", () => {
  const admin = { user: { admin: true } },
    guest = { user: { admin: false } };
  const allowed = settingsLinks(false);
  assert.equal(resolve("#/settings", guest).panel, "VPlayw Web — 常规");
  assert.equal(resolve("#/settings/%ZZ", guest).panel, "");
  for (const { panel, slug } of settingsLinks(true)) {
    const hash = settingsHash(panel);
    assert.match(hash, /^#\/settings\/[a-z]+\/[a-z]+$/);
    assert.equal(hash, "#/settings/" + slug);
    assert.equal(resolve(hash, admin).panel, panel);
    const legacy = "#/settings/" + encodeURIComponent(panel);
    assert.equal(resolve(legacy, admin).panel, panel);
    const expected = allowed.some((x) => x.slug === slug) ? panel : "";
    assert.equal(resolve(hash, guest).panel, expected);
    assert.equal(resolve(legacy, guest).panel, expected);
  }
});
