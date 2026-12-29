import { useDialog } from "./useDialog";
import { useEffect, useId, useRef, useState } from "react";
import {
  Camera,
  Image,
  Loader2,
  Lock,
  Pencil,
  RotateCcw,
  Settings,
  Shuffle,
  SlidersHorizontal,
  Tag,
  Unlock,
  Upload,
  Wallpaper,
  X,
} from "lucide-react";
import {
  api,
  clock,
  cover,
  parseFrameTime,
  randomFrameTime,
  type Media,
  type Save,
} from "./model";
const tabs = [
  ["常规", Settings],
  ["标签", Tag],
  ["海报", Image],
  ["背景", Wallpaper],
  ["高级", SlidersHorizontal],
] as const;
type ArtKind = "cover" | "bg";
type Candidate = {
  name: string;
  idx: number;
  url: string;
  kind: "poster" | "bg" | "other";
};
type Art = {
  local?: number;
  name?: string;
  fileName?: string;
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
function initialFrameSeconds(item: Media) {
  if (item.pos >= 5 && (!item.duration || item.pos < item.duration - 1)) {
    return Math.round(item.pos);
  }
  if (item.duration > 10) {
    return Math.round(Math.min(item.duration * 0.2, 60));
  }
  return 0;
}
export default function MetadataEditor({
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
  const defaultSec = String(initialFrameSeconds(item));
  const [tab, set] = useState(0),
    [batch, all] = useState(series),
    [locked, lock] = useState(item.locked || []),
    [values, change] = useState<Record<string, string>>({}),
    [art, update] = useState<Partial<Record<ArtKind, Art>>>({}),
    [frameInput, setFrameInput] = useState(defaultSec),
    [extracting, setExtracting] = useState(false),
    [err, error] = useState(""),
    [busy, wait] = useState(false);
  const [limit, setLimit] = useState(12);
  const extractController = useRef<AbortController | null>(null);
  const sliderDirty = useRef(false);
  const frameInputId = useId();
  const uploadInputId = useId();
  useEffect(() => () => extractController.current?.abort(), []);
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
  const artTab = tab === 2 || tab === 3;
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!artTab || loaded) return;
    let active = true;
    api<Candidate[]>("artworkCandidates", { id: item.id })
      .then((x) => {
        if (active) {
          list(x);
          setLoaded(true);
        }
      })
      .catch((e) => {
        if (active) error(e.message);
      });
    return () => {
      active = false;
    };
  }, [item.id, artTab, loaded]);
  const kind: ArtKind = tab === 2 ? "cover" : "bg";
  const currentArt = art[kind];
  const canExtract = kind === "bg" && ["tv", "movie"].includes(item.kind);
  const maxSeconds =
    item.duration > 1
      ? Math.max(0, Math.floor((item.duration - 0.5) * 10) / 10)
      : Math.max(0, Math.floor(item.duration * 10) / 10);
  const parsedSeconds = parseFrameTime(frameInput, item.duration);
  const sliderValue = parsedSeconds ?? 0;
  const initial = (k: Key) =>
    (k === "title" && batch ? item.show : undefined) ??
    (Array.isArray(item[k]) ? item[k].join("，") : String(item[k] ?? ""));
  const val = (k: Key) => values[k] ?? initial(k);
  const [discard, ask] = useState(false);
  const keepEditing = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (discard) keepEditing.current?.focus();
  }, [discard]);
  function dismiss() {
    if (busy) return;
    if (discard) {
      ask(false);
      return;
    }
    if (
      (Object.keys(values) as Key[]).some((k) => val(k) !== initial(k)) ||
      Object.values(art).some(Boolean) ||
      locked.length !== (item.locked?.length ?? 0) ||
      locked.some((k) => !item.locked?.includes(k))
    )
      ask(true);
    else close();
  }
  const dialog = useDialog<HTMLFormElement>(dismiss);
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
      <div className={multi ? "field long" : "field"} key={k}>
        <div className="fieldLabel">
          {names[k]}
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
        </div>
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
    if (kind === "bg") {
      extractController.current?.abort();
      extractController.current = null;
      setExtracting(false);
    }
    error("");
    const target = kind;
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      update((old) => ({
        ...old,
        [target]: {
          data: url.split(",")[1],
          preview: url,
          fileName: file.name,
        },
      }));
    };
    reader.readAsDataURL(file);
  }
  async function extract(explicitSeconds?: number) {
    const seconds =
      explicitSeconds !== undefined
        ? parseFrameTime(String(explicitSeconds), item.duration)
        : parseFrameTime(frameInput, item.duration);
    if (seconds === null) {
      error("请输入有效的时间（秒数或 分:秒，如 1260 或 21:00）");
      return;
    }
    extractController.current?.abort();
    const controller = new AbortController();
    extractController.current = controller;
    error("");
    setFrameInput(String(seconds));
    setExtracting(true);
    try {
      const result = await api<{ data: string; seconds: number }>(
        "extractFrame",
        { id: item.id, seconds },
        false,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      const preview = "data:image/jpeg;base64," + result.data;
      setFrameInput(String(result.seconds));
      update((old) => ({
        ...old,
        bg: {
          data: result.data,
          preview,
          seconds: result.seconds,
        },
      }));
    } catch (e) {
      if (!controller.signal.aborted) {
        error(e instanceof Error ? e.message : "抽帧失败");
      }
    } finally {
      if (extractController.current === controller) {
        extractController.current = null;
        setExtracting(false);
      }
    }
  }
  function resetArt(targetKind: ArtKind) {
    if (targetKind === "bg") {
      extractController.current?.abort();
      extractController.current = null;
      setExtracting(false);
    }
    error("");
    update((old) => {
      const next = { ...old };
      delete next[targetKind];
      return next;
    });
  }
  const stageHint = currentArt
    ? currentArt.seconds !== undefined
      ? `已抽取 ${clock(currentArt.seconds)}（${currentArt.seconds} 秒）画面，点击「保存修改」生效`
      : currentArt.fileName
        ? `已选择本地图片「${currentArt.fileName}」，点击「保存修改」生效`
        : currentArt.name
          ? `已选择目录图片「${currentArt.name}」，点击「保存修改」生效`
          : ""
    : "";
  return (
    <div className="editorShade">
      <form
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-label="编辑资料"
        className="editor"
        onSubmit={async (e) => {
          e.preventDefault();
          if (extracting) return;
          wait(true);
          const changedFields = (Object.keys(values) as Key[]).filter(
            (k) => val(k) !== initial(k),
          );
          const payload: Record<string, unknown> = {
            id: item.id,
            series: batch,
            lockedFields: locked,
            changedFields,
          };
          for (const key of new Set([
            ...changedFields,
            ...locked.filter((k) => !item.locked?.includes(k)),
          ])) {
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
          for (const [k, v] of Object.entries(art)) {
            if (!v) continue;
            payload[k] = v.data
              ? { data: v.data }
              : {
                  seconds: v.seconds,
                  local: v.local,
                  name: v.name,
                };
          }
          await save("edit", payload);
          wait(false);
        }}
      >
        <div className="editTitle">
          <Pencil size={19} />
          <strong>编辑 {batch ? item.show : item.title}</strong>
          <button type="button" aria-label="关闭编辑器" onClick={dismiss}>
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
                error("");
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
              <small>
                修改后自动锁定，解锁后刷新可覆盖。
                {tab ? "演员和标签用逗号或换行分隔。" : ""}
              </small>
              <div className="fieldGrid">
                {(Object.keys(names) as Key[])
                  .slice(tab ? 7 : 0, tab ? 10 : 7)
                  .map(field)}
              </div>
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
                className="secondary"
                onClick={() => save("refresh", { id: item.id }, true)}
              >
                刷新此条目元数据
              </button>
            </>
          ) : (
            <>
              <div className={`artControls ${kind}`}>
                <div className={`artPreview ${kind}`}>
                  <img
                    className={kind}
                    alt={tabs[tab][0]}
                    src={currentArt?.preview || cover(item, tab === 3)}
                  />
                  {kind === "bg" && extracting ? (
                    <div className="artMask" role="status" aria-live="polite">
                      <Loader2 className="spin" size={20} />
                      <span>正在抽帧…</span>
                    </div>
                  ) : (
                    kind === "bg" &&
                    currentArt?.seconds !== undefined && (
                      <span className="artBadge">
                        {clock(currentArt.seconds)}
                      </span>
                    )
                  )}
                </div>
                <div className="artPanel">
                  {canExtract && (
                    <div className="frameBox">
                      <div className="frameMeta">
                        <label htmlFor={frameInputId}>截取时间（秒）</label>
                        <span>
                          {parsedSeconds !== null
                            ? clock(parsedSeconds)
                            : "--:--"}
                          {item.duration > 0
                            ? ` / ${clock(item.duration)}`
                            : ""}
                        </span>
                      </div>
                      {item.duration > 0 && (
                        <input
                          type="range"
                          className="frameRange"
                          aria-label="选择抽帧时间点"
                          min={0}
                          max={maxSeconds}
                          step={1}
                          value={Math.min(sliderValue, maxSeconds)}
                          onChange={(e) => {
                            sliderDirty.current = true;
                            error("");
                            setFrameInput(e.target.value);
                          }}
                          onPointerUp={(e) => {
                            if (!sliderDirty.current) return;
                            sliderDirty.current = false;
                            void extract(Number(e.currentTarget.value));
                          }}
                          onKeyUp={(e) => {
                            if (
                              !sliderDirty.current ||
                              ![
                                "ArrowLeft",
                                "ArrowRight",
                                "ArrowUp",
                                "ArrowDown",
                                "Home",
                                "End",
                              ].includes(e.key)
                            )
                              return;
                            sliderDirty.current = false;
                            void extract(Number(e.currentTarget.value));
                          }}
                        />
                      )}
                      <div className="frameControls">
                        <input
                          id={frameInputId}
                          type="text"
                          inputMode="decimal"
                          placeholder="秒数或 分:秒"
                          value={frameInput}
                          aria-invalid={err ? true : undefined}
                          onChange={(e) => {
                            error("");
                            setFrameInput(e.target.value);
                          }}
                          onKeyDown={(e) => {
                            if (
                              e.key === "Enter" &&
                              !e.nativeEvent.isComposing
                            ) {
                              e.preventDefault();
                              void extract();
                            }
                          }}
                        />
                        {item.duration > 2 && (
                          <button
                            type="button"
                            className="frameSecondary"
                            disabled={extracting}
                            title="随机时间并抽帧"
                            onClick={() => {
                              const next = randomFrameTime(
                                item.duration,
                                parsedSeconds ?? undefined,
                              );
                              void extract(next);
                            }}
                          >
                            <Shuffle size={15} />
                            随机
                          </button>
                        )}
                        <button
                          type="button"
                          className="framePrimary"
                          disabled={extracting}
                          onClick={() => void extract()}
                        >
                          {extracting ? (
                            <Loader2 className="spin" size={15} />
                          ) : (
                            <Camera size={15} />
                          )}
                          {extracting ? "抽帧中" : "抽帧"}
                        </button>
                      </div>
                    </div>
                  )}
                  <div className="artTools">
                    <div className="artUpload">
                      <input
                        id={uploadInputId}
                        className="visually-hidden"
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        onChange={(e) => {
                          upload(e.target.files?.[0]);
                          e.target.value = "";
                        }}
                      />
                      <label htmlFor={uploadInputId} className="artUploadBtn">
                        <Upload size={15} />
                        上传本地{tabs[tab][0]}
                      </label>
                    </div>
                    {currentArt && (
                      <button
                        type="button"
                        className="artResetBtn"
                        onClick={() => resetArt(kind)}
                      >
                        <RotateCcw size={14} />
                        恢复原图
                      </button>
                    )}
                  </div>
                  {err || stageHint ? (
                    <small
                      className={err ? "artStatus error" : "artStatus"}
                      role={err ? "alert" : "status"}
                      aria-live="polite"
                    >
                      {err || stageHint}
                    </small>
                  ) : (
                    kind === "cover" && (
                      <small className="artStatus">
                        支持 JPG、PNG、WebP（不超过 10 MB），建议 2:3
                        竖版海报，或直接从下方目录选择。
                      </small>
                    )
                  )}
                </div>
              </div>
              <div className="candidateSection">
                <h3>本地目录检测到的图片</h3>
                {loaded && !candidates.length && (
                  <small>未找到可用的目录图片</small>
                )}
                <div className="candidates">
                  {[...candidates]
                    .sort((a, b) => priority(a) - priority(b))
                    .slice(0, limit)
                    .map((x) => (
                      <button
                        type="button"
                        key={x.idx}
                        title={x.name}
                        aria-pressed={currentArt?.local === x.idx}
                        onClick={() => {
                          if (kind === "bg") {
                            extractController.current?.abort();
                            extractController.current = null;
                            setExtracting(false);
                          }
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
          {discard ? (
            <div role="alert" className="discard">
              尚有未保存的修改。
              <button
                ref={keepEditing}
                type="button"
                onClick={() => ask(false)}
              >
                继续编辑
              </button>
              <button type="button" onClick={close}>
                放弃修改
              </button>
            </div>
          ) : (
            <>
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
              <button type="button" onClick={dismiss}>
                取消
              </button>
              <button disabled={busy || extracting} className="gold">
                保存修改
              </button>
            </>
          )}
        </footer>
      </form>
    </div>
  );
}
