import { useEffect, useState } from "react";
import { Account, fields } from "./Panels";
import { Keys } from "./UserMenu";
import { useDialog } from "./useDialog";
import { X } from "lucide-react";
import {
  kinds,
  api,
  code,
  cover,
  displayTitle,
  type Group,
  type Lib,
  type Media,
  type Data,
  type Save,
} from "./model";
type Props = {
  data: Data;
  save: Save;
  side: string;
  close: () => void;
  navigate: (p: string) => void;
  lib: Lib;
  group?: Group;
  edit: (g: Group) => void;
};
export function Drawers({
  data,
  save,
  side,
  close,
  navigate,
  lib,
  group,
  edit,
}: Props) {
  const [failed, setFailed] = useState(false);
  const dialog = useDialog<HTMLDivElement>(close);
  const [query, search] = useState(""),
    [offset, page] = useState(0),
    [matches, results] = useState<{ items: Media[]; total: number }>();
  useEffect(() => {
    if (side !== "list") return;
    results(undefined);
    setFailed(false);
    const controller = new AbortController();
    const timer = setTimeout(
      () =>
        api<{ items: Media[]; total: number }>(
          "search",
          { q: query.trim(), offset, limit: 50, include_facets: false },
          false,
          controller.signal,
        )
          .then((value) => {
            if (!controller.signal.aborted) results(value);
          })
          .catch(() => {
            if (!controller.signal.aborted) setFailed(true);
          }),
      query.trim() ? 180 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [side, query, offset]);

  const groupLabel = (k: string) => (k === "collection" ? "合集" : "播放列表");
  return (
    <>
      {" "}
      <button className="shade" onClick={() => close()} aria-label="关闭面板" />
      <div
        className="drawer"
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="drawer-title"
      >
        <div className="drawerHeading">
          <h2 id="drawer-title">
            {side === "library"
              ? lib.id
                ? "库设置"
                : "添加媒体库"
              : side === "switch"
                ? "家庭成员"
                : side === "keys"
                  ? "键盘快捷键"
                  : group
                    ? (group.id ? "管理" : "新建") + groupLabel(group.kind)
                    : ""}
          </h2>
          <button className="exit" aria-label="关闭" onClick={close}>
            <X />
          </button>
        </div>
        {side === "library" && (
          <form
            onSubmit={(e) => {
              const v = fields(e);
              save("library", {
                ...lib,
                ...v,
                roots: v.roots
                  .split("\n")
                  .map((r) => r.trim())
                  .filter(Boolean),
              });
            }}
          >
            <label>
              名称
              <input name="name" required defaultValue={lib.name} />
            </label>
            <label>
              类型
              <select name="kind" defaultValue={lib.kind} disabled={!!lib.id}>
                {Object.entries(kinds).map(([k, t]) => (
                  <option key={k} value={k}>
                    {t}
                  </option>
                ))}
              </select>
            </label>
            <label>
              容器内路径，每行一个
              <textarea
                name="roots"
                defaultValue={lib.roots.join("\n")}
                required
                placeholder="/media/Movies"
              />
            </label>
            <button className="gold">保存并扫描</button>
            {!!lib.id && (
              <details>
                <summary>移除媒体库</summary>
                <p>将删除库内记录和进度，保留原文件。</p>
                <button
                  type="button"
                  onClick={async () => {
                    if (await save("removeLibrary", lib)) navigate("home");
                  }}
                >
                  确认移除
                </button>
              </details>
            )}
          </form>
        )}
        {side === "switch" && <Account data={data} save={save} />}
        {side === "keys" && <Keys />}

        {side === "list" && group && (
          <form
            onSubmit={(e) =>
              save("list", {
                ...group,
                ...fields(e),
                items: group.items,
              })
            }
          >
            <input
              name="name"
              aria-label="名称"
              required
              placeholder="输入名称"
              defaultValue={group.name}
            />
            <button className="gold">保存 {group.items.length} 项</button>
            {!!group.id && (
              <details>
                <summary>删除列表</summary>
                <button
                  type="button"
                  onClick={async () => {
                    if (await save("removeList", group)) navigate("home");
                  }}
                >
                  确认删除
                </button>
              </details>
            )}
            <input
              type="search"
              aria-label="搜索全部媒体"
              placeholder="搜索全部媒体"
              value={query}
              onChange={(e) => {
                search(e.target.value);
                page(0);
              }}
            />
            {matches && matches.total > 50 && (
              <div className="actions">
                <button
                  type="button"
                  disabled={!offset}
                  onClick={() => page(offset - 50)}
                >
                  上一页
                </button>
                <span>
                  {offset + 1}–{offset + matches.items.length} / {matches.total}
                </span>
                <button
                  type="button"
                  disabled={offset + 50 >= matches.total}
                  onClick={() => page(offset + 50)}
                >
                  下一页
                </button>
              </div>
            )}
            {!matches && (
              <p role="status">
                {failed ? "加载失败，请重新搜索" : "正在加载媒体…"}
              </p>
            )}
            {matches && !matches.items.length && (
              <p role="status">
                {query.trim() ? "没有匹配的媒体" : "暂无媒体"}
              </p>
            )}
            {matches?.items.map((x) => (
              <label className="choice" key={x.id}>
                <input
                  type="checkbox"
                  checked={group.items.includes(x.id)}
                  onChange={(e) =>
                    edit({
                      ...group,
                      items: e.target.checked
                        ? [...group.items, x.id]
                        : group.items.filter((i) => i !== x.id),
                    })
                  }
                />
                <img loading="lazy" decoding="async" src={cover(x)} alt="" />
                <span>
                  {displayTitle(x)}
                  <small>
                    {[
                      x.show,
                      code(x),
                      data.libs.find((l) => l.id === x.lib)?.name,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </small>
                </span>
              </label>
            ))}
          </form>
        )}
      </div>
    </>
  );
}
