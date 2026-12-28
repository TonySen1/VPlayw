import { useEffect, useState } from "react";
import { Account, fields } from "./Panels";
import { Keys } from "./UserMenu";
import { Plus, X } from "lucide-react";
import {
  kinds,
  api,
  code,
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
  m?: Media;
  group?: Group;
  edit: (g: Group) => void;
  addList: (k: Group["kind"]) => void;
};
export function Drawers({
  data,
  save,
  side,
  close,
  navigate,
  lib,
  m,
  group,
  edit,
  addList,
}: Props) {
  const { items, lists } = data;
  const [query, search] = useState(""),
    [offset, page] = useState(0),
    [matches, results] = useState<{ items: Media[]; total: number }>();
  useEffect(() => {
    if (side !== "list" || !query.trim()) {
      results(undefined);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(
      () =>
        api<{ items: Media[]; total: number }>(
          "search",
          { q: query, offset, limit: 50 },
          false,
          controller.signal,
        )
          .then(results)
          .catch(() => {}),
      180,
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
      <div className="drawer">
        <div className="drawerHeading">
          <h2>
            {side === "library"
              ? lib.id
                ? "库设置"
                : "添加媒体库"
              : side === "switch"
                ? "家庭成员"
                : side === "keys"
                  ? "键盘快捷键"
                  : side === "add"
                    ? "添加到"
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
                  onClick={() => {
                    save("removeLibrary", lib);
                    navigate("home");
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

        {side === "add" && m && (
          <>
            {lists.map((g) => (
              <button
                key={g.id}
                disabled={g.items.includes(m.id)}
                onClick={() =>
                  save("list", { ...g, items: [...g.items, m.id] })
                }
              >
                {groupLabel(g.kind)} · {g.name}
              </button>
            ))}
            <button onClick={() => addList("collection")}>
              <Plus />
              新建合集
            </button>
            <button onClick={() => addList("playlist")}>
              <Plus />
              新建播放列表
            </button>
          </>
        )}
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
                  onClick={() => {
                    save("removeList", group);
                    navigate("home");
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
                <button
                  type="button"
                  disabled={offset + 50 >= matches.total}
                  onClick={() => page(offset + 50)}
                >
                  下一页
                </button>
              </div>
            )}
            {(matches?.items ?? items).map((x) => (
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
                {x.title} {code(x)}
              </label>
            ))}
          </form>
        )}
      </div>
    </>
  );
}
