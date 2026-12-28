import type { Data } from "./model";
import { sections } from "./SettingsPage";
export function resolve(hash: string, data: Data) {
  const home = {
    page: "home",
    panel: "",
    current: 0,
    season: 0,
    query: "",
    scope: 0,
  };
  const [path, params] = hash.replace(/^#\//, "").split("?");
  const [kind, id, extra] = path.split("/");
  if (extra !== undefined) return home;
  const n = Number(id);
  if (
    (kind === "lib" && data.libs.some((l) => l.id === n)) ||
    (kind === "list" && data.lists.some((l) => l.id === n))
  )
    return { ...home, page: kind + n };
  if (kind === "item") {
    const m = data.items.find((x) => x.id === n);
    if (m)
      return { ...home, current: n, season: m.season, page: "lib" + m.lib };
  }
  if (kind === "profile") return { ...home, panel: "profile" };
  if (kind === "settings") {
    let key;
    try {
      key = decodeURIComponent(id);
    } catch {
      return home;
    }
    for (const [title, links] of sections.slice(0, data.user.admin ? 5 : 2))
      for (const name of links) {
        const panel = title + " — " + name;
        if (key === panel || key === name) return { ...home, panel };
      }
  }
  if (kind === "search") {
    const q = new URLSearchParams(params),
      query = q.get("q")?.trim(),
      scope = Number(q.get("lib"));
    if (query && (!q.has("lib") || data.libs.some((l) => l.id === scope)))
      return { ...home, query, scope };
  }
  return home;
}
export function pageHash(page: string) {
  return "#/" + page.replace(/^(lib|list)(\d+)$/, "$1/$2");
}
