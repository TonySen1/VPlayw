import { useEffect, useRef } from "react";
import { Popup, LibraryMenu } from "./UserMenu";
import {
  remaining,
  clock,
  code,
  cover,
  type Save,
  type Lib,
  type Media,
  type Group,
  type Prefs,
  type Data,
} from "./model";
import {
  Play,
  Check,
  RefreshCw,
  SlidersHorizontal,
  Shuffle,
} from "lucide-react";
type Field = (x: string) => void;
export function LibraryTitle({
  data,
  library,
  list,
  query,
  tab,
  switchTab,
  save,
  addLibrary,
  prefs,
  update,
}: {
  data: Data;
  library?: Lib;
  list?: Group;
  query: string;
  tab: string;
  switchTab: Field;
  save: Save;
  addLibrary: (l: Lib) => void;
  prefs: Prefs;
  update: (x: Prefs) => void;
}) {
  const { user } = data;
  return (
    <div className="libTitle">
      <div>
        <div className="actions">
          <h2>{query ? "搜索结果" : library?.name || list?.name}</h2>
          {library && !query && user.admin && (
            <LibraryMenu lib={library} save={save} edit={addLibrary} />
          )}
        </div>
        {(!library || query) && <small>{data.settings.name}</small>}
      </div>
      {library && !query && (
        <nav>
          {["推荐", "资料库", "合集"].map((t) => (
            <button
              key={t}
              className={tab === t ? "selected" : ""}
              onClick={() => switchTab(t)}
            >
              {t}
            </button>
          ))}
        </nav>
      )}
      <select
        aria-label="海报尺寸"
        value={prefs.density}
        onChange={(e) => update({ ...prefs, density: e.target.value })}
      >
        {["紧凑", "标准", "宽松"].map((t) => (
          <option key={t}>{t}</option>
        ))}
      </select>
    </div>
  );
}
export const resolution = (m: Media) =>
  !m.height
    ? ""
    : m.height >= 2160
      ? "4K"
      : m.height >= 1080
        ? "1080p"
        : "720p 及以下";
export function SelectionBar({
  create,
  lists,
  save,
  exit,
  selectAll,
  count,
  ids,
}: {
  create: (kind: Group["kind"], items: number[]) => void;
  lists: Group[];
  save: Save;
  exit: () => void;
  selectAll: () => void;
  count: number;
  ids: number[];
}) {
  return (
    <div className="selectionBar">
      <strong>已选 {count} 项</strong>
      <button onClick={selectAll}>全选当前</button>
      {[true, false].map((watched) => (
        <button
          key={String(watched)}
          disabled={!count}
          onClick={() => save("progress", { ids, watched })}
        >
          {watched ? "标为已看" : "标为未看"}
        </button>
      ))}
      <select
        disabled={!count || !lists.length}
        aria-label="添加到合集 / 播放列表"
        value=""
        onChange={(e) => save("list", { id: Number(e.target.value), ids })}
      >
        <option value="" disabled>
          {lists.length ? "添加到合集 / 播放列表" : "请先创建合集或播放列表"}
        </option>
        {lists.map((x) => (
          <option key={x.id} value={x.id}>
            {x.kind === "playlist" ? "播放列表" : "合集"} · {x.name}
          </option>
        ))}
      </select>
      {count > 0 && (
        <>
          <button onClick={() => create("collection", ids)}>新建合集</button>
          <button onClick={() => create("playlist", ids)}>新建播放列表</button>
        </>
      )}
      <button onClick={exit}>退出多选</button>
    </div>
  );
}
export function Filters({
  year,
  pixels,
  setYear,
  setPixels,
  multi,
  toggleMulti,
  library,
  query,
  grouped,
  groupByShow,
  sort,
  order,
  list,
  watched,
  filter,
  genre,
  choose,
  all,
  total,
  visible,
  playAll,
  user,
  save,
}: {
  library?: Lib;
  year: string;
  pixels: string;
  setYear: Field;
  setPixels: Field;
  multi: boolean;
  toggleMulti: () => void;
  query: string;
  grouped: boolean;
  groupByShow: (v: boolean) => void;
  sort: string;
  order: Field;
  list?: Group;
  watched: string;
  filter: Field;
  genre: string;
  choose: Field;
  all: Media[];
  total: number;
  visible: Media[];
  playAll: (random?: boolean) => void;
  user: Data["user"];
  save: Save;
}) {
  return (
    <div className="actions filters">
      <SlidersHorizontal />
      {(query ? all.some((x) => x.kind === "tv") : library?.kind === "tv") && (
        <select
          aria-label="剧集视图"
          value={grouped ? "show" : "episode"}
          onChange={(e) => groupByShow(e.target.value === "show")}
        >
          <option value="show">按剧集</option>
          <option value="episode">按单集</option>
        </select>
      )}
      <select
        aria-label="排序"
        value={sort}
        onChange={(e) => order(e.target.value)}
      >
        <option value="added">{list ? "列表顺序" : "最近添加"}</option>
        <option value="name">名称</option>
        <option value="year">年份</option>
        <option value="duration">时长</option>
        <option value="album">专辑 / 曲目</option>
      </select>
      <select
        value={watched}
        aria-label="观看状态"
        onChange={(e) => filter(e.target.value)}
      >
        <option value="">所有状态</option>
        <option value="0">未看</option>
        <option value="1">已看</option>
      </select>
      <select
        value={genre}
        aria-label="类型"
        onChange={(e) => choose(e.target.value)}
      >
        <option value="">全部类型</option>
        {[...new Set(all.map((x) => x.genre).filter(Boolean))].map((g) => (
          <option key={g}>{g}</option>
        ))}
      </select>
      {all.some((x) => x.kind === "movie" || x.kind === "tv") && (
        <select
          value={pixels}
          aria-label="分辨率"
          onChange={(e) => setPixels(e.target.value)}
        >
          <option value="">全部分辨率</option>
          {["4K", "1080p", "720p 及以下"].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      )}
      <select
        value={year}
        aria-label="年份"
        onChange={(e) => setYear(e.target.value)}
      >
        <option value="">全部年份</option>
        {[...new Set(all.map((x) => x.year).filter(Boolean))]
          .sort((a, b) => Number(b) - Number(a))
          .map((y) => (
            <option key={y}>{y}</option>
          ))}
      </select>
      {(watched || genre || pixels || year) && (
        <button
          className="clearFilters"
          onClick={() => {
            filter("");
            choose("");
            setPixels("");
            setYear("");
          }}
        >
          重置筛选
        </button>
      )}
      <b className="total">{total}</b>
      <div className="spacer" />
      <button aria-pressed={multi} onClick={toggleMulti}>
        多选
      </button>
      <button
        disabled={!visible.length}
        aria-label="全部播放"
        onClick={() => playAll()}
      >
        <Play />
      </button>
      <button
        disabled={!visible.length}
        aria-label="随机播放"
        onClick={() => playAll(true)}
      >
        <Shuffle />
      </button>
      {user.admin && library && (
        <button
          aria-label="扫描库"
          onClick={() => save("scan", { id: library.id })}
        >
          <RefreshCw />
        </button>
      )}
    </div>
  );
}
export function Poster({
  context,
  current,
  selected,
  toggle,
  x,
  wide,
  group,
  start,
  view,
  user,
  save,
  act,
}: {
  x: Media;
  wide: boolean;
  context: string;
  current: boolean;
  selected?: boolean;
  toggle: () => void;
  group?: boolean;
  start: (x: Media) => void;
  view: (x: Media) => void;
  user: Data["user"];
  save: Save;
  act: (x: Media, mode: string, series: boolean) => void;
}) {
  const article = useRef<HTMLElement>(null);
  const active = context === "episode" && current;
  useEffect(() => {
    const card = article.current;
    if (!active || !card) return;
    const rail = card.closest(".rail");
    if (!rail) return;
    const rect = card.getBoundingClientRect(),
      viewport = rail.getBoundingClientRect();
    if (rect.left < viewport.left || rect.right > viewport.right)
      card.scrollIntoView({
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "instant"
          : "smooth",
        inline: "nearest",
        block: "nearest",
      });
  }, [active, x.id]);
  return (
    <article
      ref={article}
      key={x.id}
      className={[
        wide ? "wide" : x.kind,
        selected ? "chosen" : "",
        active ? "currentEpisode" : "",
      ].join(" ")}
    >
      <button
        className="poster"
        aria-pressed={selected}
        onClick={
          selected !== undefined
            ? toggle
            : () =>
                x.kind === "photo" || x.kind === "music" ? start(x) : view(x)
        }
      >
        <img loading="lazy" src={cover(x, wide)} alt={x.title} />
        {selected !== undefined && (
          <span className="pickMark">{selected && <Check />}</span>
        )}
        {context === "episode" && (
          <span className="episodeTag">第 {x.episode} 集</span>
        )}
        {!group && !!x.watched && <Check className="seen" />}
        {group && (
          <strong className="count">
            {x.total} 集 · {x.unseen} 未看
          </strong>
        )}
        {!group && !!x.pos && (
          <i style={{ width: (x.pos / x.duration) * 100 + "%" }} />
        )}
      </button>
      {selected === undefined && (
        <>
          <button
            className="quick"
            aria-label={"播放 " + (group ? x.show : x.title)}
            onClick={() => start(x)}
          >
            <Play fill="currentColor" />
          </button>
          <Popup label={(group ? x.show : x.title) + " 操作"} cls="cardMenu">
            {user.admin && (
              <button onClick={() => act(x, "edit", !!group)}>
                编辑资料 / 更换封面背景
              </button>
            )}
            {x.pos > 0 && !x.watched && (
              <button
                onClick={() =>
                  save("progress", { id: x.id, pos: 0, watched: false })
                }
              >
                从继续观看移除
              </button>
            )}
            <button
              onClick={() =>
                save(group ? "series" : "progress", {
                  id: x.id,
                  watched: !(group ? !x.unseen : x.watched),
                })
              }
            >
              {(group ? !x.unseen : x.watched) ? "标为未看" : "标为已看"}
            </button>
            {user.admin && (
              <button onClick={() => save("refresh", { id: x.id })}>
                刷新元数据
              </button>
            )}
            <button onClick={() => act(x, "add", false)}>
              添加到合集 / 播放列表
            </button>
          </Popup>
        </>
      )}
      <button
        className="caption"
        onClick={selected !== undefined ? toggle : () => view(x)}
      >
        {group ? x.show : x.title}
      </button>
      <small>
        {context === "episode"
          ? code(x) + " · " + (x.duration ? clock(x.duration) : "时长未知")
          : [
              !group && x.kind === "tv" ? x.show : "",
              group ? "" : code(x),
              x.artist,
              x.album,
              context === "episode" || context === "继续观看" ? "" : x.year,
              context === "继续观看"
                ? remaining(x.duration - x.pos)
                : x.duration
                  ? clock(x.duration)
                  : "",
            ]
              .filter(Boolean)
              .join(" · ")}
      </small>
    </article>
  );
}
