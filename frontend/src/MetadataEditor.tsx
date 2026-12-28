import { useEffect, useState } from "react";
import {
  Pencil,
  Lock,
  Unlock,
  Image,
  Tag,
  SlidersHorizontal,
  Settings,
  Wallpaper,
  X,
} from "lucide-react";
import { api, cover, type Media, type Save } from "./model";
const tabs = [
  ["常规", Settings],
  ["标签", Tag],
  ["海报", Image],
  ["背景", Wallpaper],
  ["高级", SlidersHorizontal],
] as const;
type Candidate = {
  name: string;
  idx: number;
  url: string;
  kind: "poster" | "bg" | "other";
};
type Art = {
  local?: number;
  name?: string;
  seconds?: number;
  data?: string;
  preview?: string;
};
const names = {
  title: "标题",
  sortTitle: "标题排序",
  originalTitle: "原标题",
  year: "年份",
  age: "最低年龄",
  director: "导演",
  overview: "简介",
  genre: "类型",
  cast: "演员",
  tags: "自定义标签",
};
type Key = keyof typeof names;
export function MetadataEditor({
  item,
  series,
  save,
  close,
}: {
  item: Media;
  series: boolean;
  save: Save;
  close: () => void;
}) {
  const [tab, set] = useState(0),
    [batch, all] = useState(series),
    [locked, lock] = useState(item.locked || []),
    [values, change] = useState<Record<string, string>>({}),
    [art, update] = useState<Record<string, Art>>({}),
    [err, error] = useState(""),
    [busy, wait] = useState(false);
  const [limit, setLimit] = useState(12);
  function priority(x: Candidate) {
    const base =
      x.name
        .split(/[\\/]/)
        .pop()
        ?.toLowerCase()
        .replace(/\.[^.]+$/, "") || "";
    const rank = (
      tab === 2
        ? ["poster", "folder", "cover"]
        : ["backdrop", "fanart", "landscape"]
    ).indexOf(base);
    if (rank >= 0) return rank;
    if (tab === 2 && /^season\d+-poster$/.test(base)) return 3;
    return x.kind === (tab === 2 ? "poster" : "bg") ? 4 : 5;
  }
  const [candidates, list] = useState<Candidate[]>([]);
  useEffect(() => {
    let active = true;
    api<Candidate[]>("artworkCandidates", { id: item.id })
      .then((x) => {
        if (active) list(x);
      })
      .catch((e) => {
        if (active) error(e.message);
      });
    return () => {
      active = false;
    };
  }, [item.id]);
  const kind = tab === 2 ? "cover" : "bg";
  const val = (k: Key) =>
    values[k] ??
    (k === "title" && batch ? item.show : undefined) ??
    (Array.isArray(item[k]) ? item[k].join("，") : String(item[k] ?? ""));
  function field(k: Key) {
    const active = locked.includes(k),
      multi = ["overview", "cast", "tags"].includes(k);
    const props = {
      "aria-label": names[k],
      value: val(k),
      onChange: (
        e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
      ) => {
        change({ ...values, [k]: e.target.value });
        if (!active) lock([...locked, k]);
      },
    };
    return (
      <div className="field" key={k}>
        {names[k]}
        <div>
          <button
            type="button"
            aria-label={"锁定" + names[k]}
            aria-pressed={active}
            onClick={() =>
              lock(active ? locked.filter((x) => x !== k) : [...locked, k])
            }
          >
            {active ? <Lock /> : <Unlock />}
          </button>
          {multi ? (
            <textarea {...props} />
          ) : (
            <input
              {...props}
              type={k === "age" ? "number" : "text"}
              min="0"
              max="18"
            />
          )}
        </div>
      </div>
    );
  }
  function upload(file?: File) {
    if (!file) return;
    if (
      file.size > 10485760 ||
      !["image/jpeg", "image/png", "image/webp"].includes(file.type)
    ) {
      error("请选择不超过 10 MB 的 JPG、PNG 或 WebP");
      return;
    }
    error("");
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      update((old) => ({
        ...old,
        [kind]: { data: url.split(",")[1], preview: url },
      }));
    };
    reader.readAsDataURL(file);
  }
  return (
    <div className="editorShade">
      <form
        role="dialog"
        aria-label="编辑资料"
        className="editor"
        onSubmit={async (e) => {
          e.preventDefault();
          wait(true);
          const payload: Record<string, unknown> = {
            id: item.id,
            series: batch,
            locked,
          };
          for (const key of new Set([...locked, ...Object.keys(values)])) {
            if (!(key in names)) continue;
            const value = val(key as Key);
            payload[key] =
              key === "age"
                ? Number(value)
                : ["cast", "tags"].includes(key)
                  ? value
                      .split(/[,，、\n]/)
                      .map((x) => x.trim())
                      .filter(Boolean)
                  : value;
          }
          for (const [k, v] of Object.entries(art))
            payload[k] = {
              seconds: v.seconds,
              data: v.data,
              local: v.local,
              name: v.name,
            };
          await save("edit", payload);
          wait(false);
        }}
      >
        <div className="editTitle">
          <Pencil size={19} />
          <strong>编辑 {batch ? item.show : item.title}</strong>
          <button type="button" aria-label="关闭编辑器" onClick={close}>
            <X />
          </button>
        </div>
        <nav>
          {tabs.map(([name, Icon], i) => (
            <button
              type="button"
              className={tab === i ? "active" : ""}
              key={name}
              onClick={() => {
                setLimit(12);
                set(i);
              }}
            >
              <Icon />
              {name}
            </button>
          ))}
        </nav>
        <section key={tab}>
          {tab < 2 ? (
            <>
              {(Object.keys(names) as Key[])
                .slice(tab ? 7 : 0, tab ? 10 : 7)
                .map(field)}
              <small>
                {tab ? "演员和标签用逗号或换行分隔。" : ""}
                修改后自动锁定，解锁后刷新可覆盖。
              </small>
            </>
          ) : tab === 4 ? (
            <>
              <h2>媒体信息</h2>
              <p>
                {item.width} × {item.height} · {item.codec} ·{" "}
                {(item.bitrate / 1e6).toFixed(2)} Mbps
              </p>
              <p>
                音轨 {item.audio.length} · 字幕 {item.subs.length}
              </p>
              <p>{item.path}</p>
              <button
                type="button"
                onClick={() => save("refresh", { id: item.id }, true)}
              >
                刷新此条目元数据
              </button>
            </>
          ) : (
            <>
              <div className="artControls">
                {" "}
                <img
                  className={kind}
                  alt={tabs[tab][0]}
                  src={art[kind]?.preview || cover(item, tab === 3)}
                />
                <div>
                  {" "}
                  <label>
                    上传本地{tabs[tab][0]}
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      onChange={(e) => upload(e.target.files?.[0])}
                    />
                  </label>
                  {["tv", "movie"].includes(item.kind) && (
                    <div className="actions">
                      <label>
                        时间（秒）
                        <input
                          id="frame"
                          type="number"
                          min="0"
                          max={item.duration}
                          defaultValue={art[kind]?.seconds ?? 0}
                          step=".1"
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() =>
                          update({
                            ...art,
                            [kind]: {
                              seconds: (
                                document.querySelector(
                                  "#frame",
                                ) as HTMLInputElement
                              ).valueAsNumber,
                            },
                          })
                        }
                      >
                        从视频重抽帧
                      </button>
                    </div>
                  )}
                  {art[kind]?.seconds !== undefined && (
                    <small>保存时提取第 {art[kind].seconds} 秒画面</small>
                  )}
                  <p>{err}</p>
                </div>
              </div>
              <div className="candidateSection">
                <h3>本地目录检测到的图片</h3>
                {!candidates.length && <small>未找到可用的目录图片</small>}
                <div className="candidates">
                  {[...candidates]
                    .sort((a, b) => priority(a) - priority(b))
                    .slice(0, limit)
                    .map((x) => (
                      <button
                        type="button"
                        key={x.idx}
                        title={x.name}
                        aria-pressed={art[kind]?.local === x.idx}
                        onClick={() => {
                          error("");
                          update({
                            ...art,
                            [kind]: {
                              local: x.idx,
                              name: x.name,
                              preview: x.url,
                            },
                          });
                        }}
                      >
                        <img loading="lazy" src={x.url} alt="" />
                        <span>{x.name}</span>
                      </button>
                    ))}
                </div>
                {candidates.length > limit && (
                  <button type="button" onClick={() => setLimit((n) => n + 12)}>
                    显示更多 (剩余 {candidates.length - limit} 张)
                  </button>
                )}
              </div>
            </>
          )}
        </section>
        <footer>
          {item.kind === "tv" && (
            <label className="choice">
              <input
                type="checkbox"
                checked={batch}
                onChange={(e) => all(e.target.checked)}
              />
              应用到整部剧集
            </label>
          )}
          <div className="spacer" />
          <button type="button" onClick={close}>
            取消
          </button>
          <button disabled={busy} className="gold">
            保存修改
          </button>
        </footer>
      </form>
    </div>
  );
}
