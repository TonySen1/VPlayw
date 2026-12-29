import type { Data } from "./model";
export const sections = [
  {
    title: "用户",
    prefix: "user",
    links: { account: "账号", family: "家庭成员", lists: "片单" },
  },
  {
    title: "VPlayw Web",
    prefix: "web",
    links: { general: "常规", quality: "质量", player: "播放器" },
  },
  {
    title: "状态",
    prefix: "status",
    links: { dashboard: "面板", warnings: "警告" },
  },
  {
    title: "设置",
    prefix: "server",
    links: {
      general: "常规",
      agents: "元数据代理",
      library: "资料库",
      transcoder: "转码器",
    },
  },
  {
    title: "管理",
    prefix: "manage",
    links: {
      libraries: "媒体库",
      backup: "备份与恢复",
      troubleshooting: "故障排除",
    },
  },
].map(({ title, prefix, links }) => ({
  title,
  admin: prefix !== "user" && prefix !== "web",
  links: Object.entries(links).map(([key, name]) => ({
    name,
    panel: title + " — " + name,
    slug: prefix + "/" + key,
    label:
      key === "general" ? (prefix === "web" ? "Web 常规" : "服务器常规") : name,
  })),
}));
export function settingsLinks(admin: boolean) {
  return sections.filter((s) => admin || !s.admin).flatMap((s) => s.links);
}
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
  if (kind !== "settings" && extra !== undefined) return home;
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
    try {
      const key =
        decodeURIComponent(path.slice("settings/".length)) || "web/general";
      const link = settingsLinks(data.user.admin).find((x) =>
        [x.panel, x.name, x.slug].includes(key),
      );
      if (link) return { ...home, panel: link.panel };
    } catch {
      return home;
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
export function settingsHash(panel: string) {
  return (
    "#/settings/" +
    (settingsLinks(true).find((x) => x.panel === panel)?.slug ?? "web/general")
  );
}
export function pageHash(page: string) {
  return "#/" + page.replace(/^(lib|list)(\d+)$/, "$1/$2");
}
