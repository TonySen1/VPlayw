import { VirtualGrid, usePages, size } from "./Paging";
import { Navigation, Login, groupLabel } from "./Navigation";
import { HomePage } from "./HomePage";
import { pageHash, resolve, settingsHash, settingsLinks } from "./routes";
import { resumable } from "./model";
import { Details, Rail } from "./Details";
import { Profile } from "./Profile";
import {
  LibraryTitle,
  Filters,
  Poster,
  SelectionBar,
  resolution,
} from "./LibraryView";
import { Drawers } from "./Drawers";
import { Loading } from "./Loading";
import { useSession } from "./hooks/useSession";
import { useLibrarySync } from "./hooks/useLibrarySync";
import { useMediaSelection } from "./hooks/useMediaSelection";
import { usePlaybackQueue } from "./hooks/usePlaybackQueue";
import { ActivityProvider } from "./hooks/useActivity";
import { Popup } from "./UserMenu";
import { preferences, savePreferences, type Prefs } from "./model";
import { useEffect, useEffectEvent, useState, lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { ArrowLeft, Check, Layers, Play, Plus, X } from "lucide-react";
import {
  api,
  genreTags,
  clock,
  episodes,
  resumeEpisode,
  home,
  type Media,
  type Kind,
  type Lib,
  type Group,
} from "./model";
import "./style.css";

const Player = lazy(() => import("./Player"));
const SettingsPage = lazy(() => import("./SettingsPage"));
const MetadataEditor = lazy(() => import("./MetadataEditor"));
const blank = { name: "", id: 0, roots: [], kind: "movie" as Kind };

function App() {
  const [prefs, setPrefs] = useState(preferences),
    [panel, configurePage] = useState(""),
    [tab, switchTab] = useState("资料库");
  const [target, pick] = useState<Media>(),
    [batch, setBatch] = useState(false),
    [notice, notify] = useState("");
  function update(x: Prefs) {
    setPrefs(savePreferences(x));
  }
  function settingsPage(name: string) {
    if (!name) {
      route(history.state?.media || "#/home");
      return;
    }
    route(name === "profile" ? "#/profile" : settingsHash(name));
  }
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => notify(""), 2500);
    return () => clearTimeout(id);
  }, [notice]);
  const session = useSession(() => {
    stop();
    clearSelection();
  });
  const { data, set, setup, error, fail, load, reset } = session;
  const [side, open] = useState(""),
    [nav, menu] = useState(false),
    [page, go] = useState("home"),
    [scope, setScope] = useState(0),
    [query, search] = useState("");
  const [current, detail] = useState(0),
    [season, select] = useState(0);
  const [sort, order] = useState("added"),
    [watched, filter] = useState(""),
    [year, setYear] = useState(""),
    [pixels, setPixels] = useState(""),
    [genre, choose] = useState("");
  const [lib, configure] = useState<Lib>(blank),
    [group, edit] = useState<Group>();
  const [extra, extend] = useState<Media[]>([]);
  const library = data?.libs.find((l) => page === "lib" + l.id),
    list = data?.lists.find((g) => page === "list" + g.id);
  const [grouped, groupByShow] = useState(true);
  const aggregate = grouped && !!(query || library?.kind === "tv");
  const key =
    data && !current && (query || (library && tab === "资料库"))
      ? JSON.stringify({
          lib: query ? scope : library?.id,
          q: query,
          year,
          pixels,
          watched,
          genre,
          sort,
          grouped: aggregate,
        })
      : "";
  const [revision, refreshGrid] = useState(0);
  const { pages, rangeTo } = usePages(key, data?.items, revision, fail);
  useLibrarySync(session, key, pages[0]?.total, () =>
    refreshGrid((n) => n + 1),
  );
  const {
    selection,
    clearSelection,
    selectAll,
    toggleMulti,
    toggle,
    selectionKeys,
    keyFor,
    matchingIds,
    selectedIds,
  } = useMediaSelection(key, aggregate, fail);
  useEffect(() => {
    extend([]);
  }, [current, list?.id, library?.id, tab, data?.user.id]);
  useEffect(() => {
    const cancel = new AbortController();
    if (data && (current || list || (library && tab === "推荐"))) {
      api<{ items: Media[] }>(
        current ? "item" : list ? "selected" : "recommend",
        { id: current, ids: list?.items, lib: library?.id },
        false,
        cancel.signal,
      )
        .then((x) => {
          if (!cancel.signal.aborted) extend(x.items);
        })
        .catch((e) => {
          if (!cancel.signal.aborted) fail(e.message);
        });
    }
    return () => cancel.abort();
  }, [current, list, library, tab, data?.items]);
  const ready = !!data;
  const restore = useEffectEvent(async () => {
    if (!data) return;
    const hash =
      location.hash ||
      (prefs.remember
        ? localStorage.getItem("vp.route") ||
          pageHash(localStorage.getItem("vp.page") || "home")
        : "#/home");
    let routing = data;
    const id = Number(hash.match(/^#\/item\/(\d+)$/)?.[1]);
    if (id && !data.items.some((x) => x.id === id)) {
      const result = await api<{ items: Media[] }>("item", { id }).catch(
        () => null,
      );
      if (location.hash && hash !== location.hash) return;
      if (result) routing = { ...data, items: result.items };
    }
    const target = resolve(hash, routing);
    const url =
      target.panel && target.panel !== "profile"
        ? settingsHash(target.panel)
        : target.page === "home" && !target.query && !target.panel
          ? "#/home"
          : hash;
    if (location.hash !== url) history.replaceState(null, "", url);
    if (prefs.remember) localStorage.setItem("vp.route", url);
    configurePage(target.panel);
    go(target.page);
    detail(target.current);
    select(target.season);
    search(target.query);
    setScope(target.scope);
    switchTab("资料库");
    pick(undefined);
    menu(false);
    open("");
    filter("");
    choose("");
    order("added");
    setYear("");
    setPixels("");
    clearSelection();
    groupByShow(true);
    window.scrollTo(0, 0);
  });
  useEffect(() => {
    if (!ready) return;
    const changed = () => restore();
    changed();
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, [ready, data?.user.id]);
  function route(hash: string) {
    if (hash !== location.hash)
      history.pushState(
        {
          from: location.hash,
          media: panel ? history.state?.media : location.hash,
        },
        "",
        hash,
      );
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  }
  function back() {
    if (history.state?.from) history.back();
    else route(pageHash(page));
  }
  function results(q: string, lib?: number) {
    if (!q) {
      back();
      return;
    }
    route(
      "#/search?" +
        new URLSearchParams({ q, ...(lib ? { lib: String(lib) } : {}) }),
    );
  }

  const loaded = Object.values(pages).flatMap((p) => p.items);
  const items = current
    ? [
        ...extra,
        ...(data?.items ?? []).filter((x) => !extra.some((y) => y.id === x.id)),
      ]
    : key
      ? loaded
      : list || library
        ? extra
        : (data?.items ?? []);
  const m = items.find((x) => x.id === current);
  const all = key ? pages[0]?.facets || [] : items;
  const visible = key
    ? loaded
    : all
        .filter(
          (x) =>
            (!watched || String(x.watched) === watched) &&
            (!year || String(x.year) === year) &&
            (!pixels || resolution(x) === pixels) &&
            (!genre || genreTags(x.genre).includes(genre)),
        )
        .sort((a, b) =>
          sort === "name"
            ? (a.sortTitle || a.title).localeCompare(
                b.sortTitle || b.title,
                "zh",
              )
            : sort === "year"
              ? Number(b.year) - Number(a.year)
              : sort === "duration"
                ? b.duration - a.duration
                : sort === "album"
                  ? (a.album || "").localeCompare(b.album || "") ||
                    Number(a.track) - Number(b.track)
                  : 0,
        );

  const { queue, index, jump, playing, start, stop, playAll } =
    usePlaybackQueue({
      current,
      items,
      visible,
      matchingIds: key ? matchingIds : undefined,
      fail,
      onStart: () => open(""),
    });
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        e.key === "/" &&
        !queue.length &&
        !side &&
        !(
          e.target instanceof HTMLInputElement ||
          e.target instanceof HTMLTextAreaElement
        )
      ) {
        e.preventDefault();
        document.querySelector<HTMLInputElement>(".search input")?.focus();
      }
      if (e.key === "Escape" && (!queue.length || nav || side)) {
        if (side) open("");
        else if (nav) menu(false);
        else if (panel || current || query) back();
        else navigate("home");
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [queue.length, side, nav, panel, current, query, page]);

  useEffect(() => {
    document.title = (data?.settings.name || "VPlayw") + " · 私人影院";
  }, [data?.settings.name]);
  useEffect(() => {
    const desktop = matchMedia("(width >= 900px)");
    const closeNav = () => menu(false);
    desktop.addEventListener("change", closeNav);
    return () => desktop.removeEventListener("change", closeNav);
  }, []);
  function navigate(p: string) {
    route(pageHash(p));
  }
  async function save(op: string, payload: unknown = {}, stay = false) {
    fail("");
    try {
      await api(op, payload);
      if (op === "stop") window.dispatchEvent(new Event("activitychange"));
      if (!["login", "logout", "setup"].includes(op))
        notify(
          ["refresh", "scan", "rebuild"].includes(op)
            ? "已提交扫描或刷新"
            : "已保存修改",
        );
      // A queued scan has no new rows yet. Let the completion poll refresh them.
      if (op === "scan" && data?.scan) {
        set((d) =>
          d?.scan ? { ...d, scan: { ...d.scan, running: true } } : d,
        );
        return true;
      }
      if (op === "logout" || (op === "login" && data)) reset();
      if (op !== "logout") await load();
      if (!stay) open("");
      if (["library", "settings", "refresh", "rebuild"].includes(op))
        setTimeout(load, 1100);
      return true;
    } catch (e) {
      fail((e as Error).message);
      return false;
    }
  }
  const alert = error && (
    <button role="alert" onClick={() => fail("")}>
      {error} <X />
    </button>
  );
  if (!data) return <Login {...{ setup, save, alert }} />;
  const { user, lists, scan } = data;
  function view(x: Media) {
    route("#/item/" + x.id);
  }
  const cards = visible;
  const total = key ? pages[0]?.total || 0 : cards.length;
  function card(x: Media, wide = false, show = false, context = "") {
    const selectable = context === "grid" && selection !== null;
    const key = keyFor(x);
    const group = show && !!x.members;
    return (
      <Poster
        key={x.id}
        x={x}
        wide={wide}
        group={group}
        context={context}
        current={current === x.id}
        selected={selectable ? selectionKeys.has(key) : undefined}
        toggle={() => toggle(x)}
        start={(x) => start(x, list ? visible : undefined)}
        view={view}
        user={user}
        save={save}
        addOptions={addOptions(x)}
        act={act}
      />
    );
  }
  function row(label: string, arr: Media[], wide = false) {
    return (
      arr.length > 0 && (
        <section key={label}>
          <h2>{label}</h2>
          <Rail>
            {arr.map((x) =>
              card(x, wide, false, wide && m ? "episode" : label),
            )}
          </Rail>
        </section>
      )
    );
  }
  function addLibrary(l: Lib = blank) {
    configure(l);
    open("library");
    menu(false);
  }
  function addList(kind: Group["kind"], g?: Group) {
    edit(g || { kind, id: 0, name: "", items: [] });
    open("list");
    menu(false);
  }
  function addOptions(x: Media) {
    return (
      <>
        {lists.map((g) => (
          <button
            key={g.id}
            disabled={g.items.includes(x.id)}
            onClick={() => save("list", { ...g, items: [...g.items, x.id] })}
          >
            {groupLabel(g.kind)} · {g.name}
          </button>
        ))}
        {(["collection", "playlist"] as const).map((kind) => (
          <button
            key={kind}
            onClick={() =>
              addList(kind, { kind, id: 0, name: "", items: [x.id] })
            }
          >
            <Plus />
            新建{groupLabel(kind)}
          </button>
        ))}
      </>
    );
  }
  const eps = m ? episodes(items, m) : [];
  const seasonItems = eps.filter((x) => x.season === season);
  const buttons = (x: Media) => (
    <button
      className="gold"
      onClick={() => start(x, list ? visible : undefined)}
    >
      <Play fill="currentColor" />
      {resumable(x)
        ? "继续播放 " + clock(x.pos)
        : x.kind === "photo"
          ? "查看照片"
          : "播放"}
    </button>
  );
  function act(x: Media, mode: string, series = false) {
    pick(x);
    setBatch(series);
    open(mode);
  }
  const selected = target || m;
  return (
    <ActivityProvider user={user} panel={panel}>
      <div
        className={[
          "shell",
          panel && panel !== "profile" ? "setting" : "",
          prefs.collapsed ? "collapsed" : "",
        ].join(" ")}
        data-density={prefs.density}
      >
        {notice && (
          <div className="toast" role="status">
            {notice}
          </div>
        )}
        <Navigation
          {...{
            data,
            save,
            alert,
            nav,
            menu,
            prefs,
            update,
            page,
            panel,
            query,
            library,
            list,
            navigate,
            settingsPage,
            open,
            addLibrary,
            addList,
            view,
            results,
          }}
        />
        <main>
          {panel && panel !== "profile" && (
            <select
              className="sectionPicker"
              aria-label="设置分区"
              value={panel}
              onChange={(e) => settingsPage(e.target.value)}
            >
              {settingsLinks(user.admin).map((x) => (
                <option key={x.slug} value={x.panel}>
                  {x.panel}
                </option>
              ))}
            </select>
          )}
          {panel === "profile" ? (
            <Profile
              data={data}
              save={save}
              account={() => settingsPage("用户 — 账号")}
              hour12={prefs.time === "12"}
              view={view}
            />
          ) : panel ? (
            <Suspense fallback={<Loading />}>
              <SettingsPage
                key={panel}
                page={panel}
                data={data}
                save={save}
                prefs={prefs}
                update={update}
                library={addLibrary}
                list={addList}
                profile={() => settingsPage("profile")}
              />
            </Suspense>
          ) : (
            <>
              {m ? (
                <>
                  <button onClick={back}>
                    <ArrowLeft />
                    返回
                  </button>
                  <Details
                    related={(q) => results(q, m.lib)}
                    key={m.id}
                    m={m}
                    admin={user.admin}
                    actions={
                      <div className="actions">
                        {buttons(m)}
                        <button
                          onClick={() =>
                            save("progress", { id: m.id, watched: !m.watched })
                          }
                        >
                          <Check />
                          {m.watched ? "标为未看" : "标为已看"}
                        </button>
                        <Popup
                          label="添加到"
                          cls="addTo"
                          trigger={
                            <>
                              <Plus />
                              添加到
                            </>
                          }
                        >
                          {addOptions(m)}
                        </Popup>
                        {user.admin && (
                          <button onClick={() => act(m, "edit")}>
                            编辑资料
                          </button>
                        )}
                        {user.admin && (
                          <button onClick={() => save("refresh", { id: m.id })}>
                            刷新元数据
                          </button>
                        )}
                      </div>
                    }
                  >
                    {eps.length > 0 && (
                      <>
                        <div className="seasonBar">
                          <div className="actions">
                            {" "}
                            {[...new Set(eps.map((x) => x.season))].map((s) => (
                              <button
                                className={s === season ? "active" : ""}
                                key={s}
                                onClick={() => {
                                  if (s !== season)
                                    view(
                                      resumeEpisode(
                                        eps.filter((item) => item.season === s),
                                      ),
                                    );
                                }}
                              >
                                第 {s} 季
                              </button>
                            ))}
                          </div>
                          <div className="actions">
                            {" "}
                            {[true, false].map((w) => (
                              <button
                                className="secondary"
                                key={String(w)}
                                onClick={() =>
                                  save("season", {
                                    id: eps.find((x) => x.season === season)
                                      ?.id,
                                    watched: w,
                                  })
                                }
                              >
                                整季标为{w ? "已看" : "未看"}
                              </button>
                            ))}
                          </div>
                        </div>
                        {row(
                          `第 ${season} 季 · 共 ${seasonItems.length} 集`,
                          seasonItems,
                          true,
                        )}
                      </>
                    )}
                  </Details>{" "}
                  {row(
                    "同类推荐",
                    items
                      .filter(
                        (x) =>
                          x.id !== m.id &&
                          x.kind === m.kind &&
                          (!x.show || x.show !== m.show),
                      )
                      .sort(
                        (a, b) =>
                          Number(b.genre === m.genre) -
                          Number(a.genre === m.genre),
                      )
                      .slice(0, 12),
                  )}
                </>
              ) : page === "home" && !query ? (
                <HomePage
                  {...{ data, buttons, view, addLibrary, navigate, row }}
                />
              ) : (
                <>
                  <LibraryTitle
                    {...{
                      data,
                      library,
                      list,
                      query,
                      tab,
                      switchTab: (t: string) => {
                        switchTab(t);
                        clearSelection();
                      },
                      save,
                      addLibrary,
                      prefs,
                      update,
                    }}
                  />
                  <div className="actions">
                    {list && !query && (
                      <>
                        <button onClick={() => addList(list.kind, list)}>
                          管理列表
                        </button>
                        {visible.length > 0 && (
                          <button
                            className="gold"
                            onClick={() => start(visible[0], visible)}
                          >
                            <Play />
                            全部播放
                          </button>
                        )}
                      </>
                    )}
                  </div>
                  {library && !query && tab === "推荐" ? (
                    <>
                      {home(all).map((r, i) =>
                        row(["继续观看", "下一集", "最近添加"][i], r, i < 2),
                      )}
                      {!all.length && <p>尚无媒体</p>}
                    </>
                  ) : library && !query && tab === "合集" ? (
                    <div className="collectionGrid">
                      {!lists.some((g) => g.kind === "collection") && (
                        <div className="collectionIntro">
                          <Layers />
                          <h2>创建第一个合集</h2>
                          <p>
                            把同一系列或主题的作品放在一起。也可以在资料库中多选后添加。
                          </p>
                        </div>
                      )}
                      {lists
                        .filter((g) => g.kind === "collection")
                        .map((g) => (
                          <button
                            key={g.id}
                            onClick={() => navigate("list" + g.id)}
                          >
                            <Layers />
                            {g.name} · {g.items.length}
                          </button>
                        ))}
                      <button onClick={() => addList("collection")}>
                        <Plus />
                        新建合集
                      </button>
                    </div>
                  ) : (
                    <>
                      {selection && (
                        <SelectionBar
                          create={(kind, ids) =>
                            addList(kind, {
                              id: 0,
                              kind,
                              name: "",
                              items: [...new Set(ids)],
                            })
                          }
                          lists={lists}
                          save={save}
                          selectAll={() => selectAll(cards)}
                          count={selectionKeys.size}
                          ids={selectedIds}
                        />
                      )}
                      <Filters
                        year={year}
                        pixels={pixels}
                        setYear={setYear}
                        setPixels={setPixels}
                        multi={!!selection}
                        toggleMulti={toggleMulti}
                        {...{
                          library,
                          query,
                          grouped,
                          groupByShow: (value: boolean) => {
                            groupByShow(value);
                            clearSelection();
                          },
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
                        }}
                      />
                      <VirtualGrid
                        density={prefs.density}
                        square={
                          library
                            ? ["music", "photo"].includes(library.kind)
                            : all.length > 0 &&
                              all.every(
                                (x) => x.kind === "music" || x.kind === "photo",
                              )
                        }
                        loading={!!key && !pages[0]}
                        total={total}
                        rangeTo={rangeTo}
                        get={(i) =>
                          key
                            ? pages[Math.floor(i / size)]?.items[i % size]
                            : cards[i]
                        }
                        render={(x) => card(x, false, aggregate, "grid")}
                      />
                      {!visible.length && !(key && !pages[0]) && (
                        <p role="status">
                          {scan?.running && library && !query
                            ? "正在扫描媒体，入库后会自动显示…"
                            : "没有匹配的媒体"}
                        </p>
                      )}
                    </>
                  )}
                </>
              )}
            </>
          )}
        </main>
        {side === "edit" && selected ? (
          <Suspense fallback={<Loading overlay />}>
            <MetadataEditor
              item={selected}
              series={batch}
              save={save}
              close={() => open("")}
            />
          </Suspense>
        ) : (
          side && (
            <Drawers
              key={side}
              data={{ ...data, items }}
              save={save}
              side={side}
              close={() => open("")}
              navigate={navigate}
              lib={lib}
              group={group}
              edit={edit}
            />
          )
        )}

        {playing && (
          <Suspense fallback={<p>正在载入播放器…</p>}>
            <Player
              prefs={prefs}
              update={update}
              defaultQuality={data.settings.quality}
              key={playing.id}
              item={resumable(playing) ? playing : { ...playing, pos: 0 }}
              close={() => {
                stop();
                setTimeout(load, 500);
              }}
              next={queue[index + 1] ? () => jump(index + 1) : undefined}
              prev={index ? () => jump(index - 1) : undefined}
            />
          </Suspense>
        )}
      </div>
    </ActivityProvider>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
