import { VirtualGrid, usePages, size } from "./Paging";
import { InstantSearch } from "./InstantSearch";
import { pageHash, resolve } from "./routes";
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
import { fields } from "./Panels";
import { Drawers } from "./Drawers";
import { SettingsPage, SettingsNav } from "./SettingsPage";
import { MetadataEditor } from "./MetadataEditor";
import { UserMenu, LibraryMenu } from "./UserMenu";
import { preferences, savePreferences, type Prefs } from "./model";
import { Wrench } from "lucide-react";
import {
  useRef,
  useEffect,
  useEffectEvent,
  useState,
  lazy,
  Suspense,
} from "react";
import { createRoot } from "react-dom/client";
import {
  Activity,
  ArrowLeft,
  Check,
  Clapperboard,
  Film,
  FolderPlus,
  Home,
  Images,
  Layers,
  Library,
  LibraryBig,
  ListMusic,
  Menu,
  Music,
  Play,
  Plus,
  Tv,
  X,
} from "lucide-react";
import {
  api,
  clock,
  code,
  cover,
  episodes,
  resumeEpisode,
  home,
  kinds,
  type Data,
  type Media,
  type Kind,
  type Lib,
  type Group,
  type Session,
} from "./model";
import "./style.css";
import "./shell.css";
const groupLabel = (k: string) => (k === "collection" ? "合集" : "播放列表");
const Player = lazy(() => import("./Player"));
const icons = { movie: Film, tv: Tv, music: Music, photo: Images };
const logo = (name = "VPlayw") => (
  <div className="logo">
    <i />
    {name}
  </div>
);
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
    route(
      name === "profile"
        ? "#/profile"
        : "#/settings/" + encodeURIComponent(name),
    );
  }
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => notify(""), 2500);
    return () => clearTimeout(id);
  }, [notice]);
  const [data, set] = useState<Data>(),
    [setup, init] = useState<boolean>(),
    [error, fail] = useState("");
  const [side, open] = useState(""),
    [nav, menu] = useState(false),
    [page, go] = useState("home"),
    [scope, setScope] = useState(0),
    [query, search] = useState("");
  const [current, detail] = useState(0),
    [season, select] = useState(0),
    [queue, play] = useState<Media[]>([]),
    [index, jump] = useState(0);
  const [sort, order] = useState("added"),
    [watched, filter] = useState(""),
    [year, setYear] = useState(""),
    [pixels, setPixels] = useState(""),
    [selection, setSelection] = useState<string[] | null>(null),
    [genre, choose] = useState("");
  const [lib, configure] = useState<Lib>(blank),
    [group, edit] = useState<Group>();
  const [sessions, active] = useState<Session[]>([]);
  const generation = useRef(0);
  async function load() {
    const id = ++generation.current;
    try {
      const next = await api<Data>("bootstrap");
      if (id !== generation.current) return false;
      set(next);
      return true;
    } catch (e) {
      const message = (e as Error).message;
      if (id === generation.current && message !== "请重新登录") fail(message);
      return false;
    }
  }
  const reset = () => {
    generation.current++;
    lastCount.current = null;
    set(undefined);
    play([]);
    history.replaceState(null, "", "#/home");
    init(false);

    fail("");
  };
  useEffect(() => {
    window.addEventListener("locked", reset);
    fetch("/api/status")
      .then((r) => r.json())
      .then((s) => {
        init(s.setup);
        if (s.authenticated) void load();
      })
      .catch(() => fail("无法连接服务器"));
    return () => window.removeEventListener("locked", reset);
  }, []);
  const sync = useEffectEvent(async (signal: AbortSignal) => {
    if (!data || document.hidden) return;
    const id = generation.current;
    const { scan, count } = await api<Pick<Data, "scan"> & { count: number }>(
      "sync",
      {},
      false,
      signal,
    );
    if (signal.aborted || id !== generation.current) return;
    // A scan may start and finish between polls without changing the count.
    const finished =
      data.scan?.running || scan?.finished !== data.scan?.finished;
    const changed = lastCount.current !== null && lastCount.current !== count;
    // Refresh just the visible grid as rows arrive, including the first poll
    // after opening a library that had no results yet.
    if (
      key &&
      scan?.running &&
      (changed || (lastCount.current === null && !pages[0]?.total))
    ) {
      refreshGrid((n) => n + 1);
    }
    if (!scan?.running && (finished || changed)) {
      if (!(await load())) return;
    } else if (JSON.stringify(scan) !== JSON.stringify(data.scan)) {
      set((d) => (d ? { ...d, scan } : d));
    }
    lastCount.current = count;
  });
  useEffect(() => {
    if (!data) return;
    const controller = new AbortController();
    let busy = false;
    const refresh = async () => {
      if (busy) return;
      busy = true;
      try {
        await sync(controller.signal);
      } catch (e) {
        if (!controller.signal.aborted) fail((e as Error).message);
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(refresh, data.scan?.running ? 2000 : 10000);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [data?.user.id, data?.scan?.running]);
  useEffect(() => {
    if (!data?.user.admin) {
      active([]);
      return;
    }
    const poll = () =>
      api<Session[]>("activity")
        .then(active)
        .catch(() => {});
    void poll();
    const id = setInterval(poll, panel === "状态 — 面板" ? 2000 : 6000);
    return () => clearInterval(id);
  }, [data?.user.admin, panel]);
  const lastCount = useRef<number | null>(null);
  const [extra, extend] = useState<Media[]>([]);
  const [allGroups, rememberGroups] = useState<Record<string, number[]>>({});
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
  useEffect(() => {
    rememberGroups({});
    setSelection((old) => (old ? [] : null));
  }, [key]);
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
      target.page === "home" && !target.query && !target.panel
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
    setSelection(null);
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
      if (e.key === "Escape" && !queue.length) {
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
  function navigate(p: string) {
    route(pageHash(p));
  }
  async function save(op: string, payload: unknown = {}, stay = false) {
    fail("");
    try {
      await api(op, payload);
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
        return;
      }
      if (op === "logout" || (op === "login" && data)) reset();
      if (op !== "logout") await load();
      if (!stay) open("");
      if (["library", "settings", "refresh", "rebuild"].includes(op))
        setTimeout(load, 1100);
    } catch (e) {
      fail((e as Error).message);
    }
  }
  const alert = error && (
    <button role="alert" onClick={() => fail("")}>
      {error} <X />
    </button>
  );
  if (!data)
    return (
      <main className="gate">
        {logo()}
        {setup !== undefined && (
          <form
            className="login"
            onSubmit={(e) => save(setup ? "setup" : "login", fields(e))}
          >
            <div className="reel">
              <Clapperboard size={40} />
            </div>
            <small>VPLAYW &nbsp; / &nbsp; 私人影院</small>
            <h1>{setup ? "创建管理员" : "欢迎回来"}</h1>
            <p>
              {setup
                ? "设置首个账户，开始整理你的媒体库。"
                : "使用管理员密码或家庭成员 PIN 登录。"}
            </p>
            <label>
              用户名
              <input name="name" required autoComplete="username" />
            </label>
            <label>
              密码{!setup ? "或 PIN" : ""}
              <input
                name="password"
                type="password"
                minLength={setup ? 8 : 4}
                placeholder={setup ? "至少 8 位" : "输入密码或 4 位 PIN"}
                required
                autoComplete={setup ? "new-password" : "current-password"}
              />
            </label>
            <button className="gold">
              {setup ? "创建并进入" : "登录"}
              <Play />
            </button>
          </form>
        )}
        {alert}
      </main>
    );
  const { user, libs, lists, scan } = data;
  const loaded = Object.values(pages).flatMap((p) => p.items);
  const items = current
    ? [...extra, ...data.items.filter((x) => !extra.some((y) => y.id === x.id))]
    : key
      ? loaded
      : list || library
        ? extra
        : data.items;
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
            (!genre || x.genre === genre),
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
  const rows = home(data.items),
    hero = rows[0][0] || data.items[0];
  function start(x: Media, set?: Media[]) {
    if (!set && x.kind === "tv" && !current) {
      void api<{ items: Media[] }>("item", { id: x.id })
        .then((r) => {
          const q = episodes(r.items, x);
          start(q.find((y) => y.id === x.id) || x, q);
        })
        .catch((e) => fail(e.message));
      return;
    }
    const q =
      set ||
      (x.kind === "tv"
        ? episodes(items, x)
        : x.kind === "movie"
          ? [x]
          : visible.filter((y) => y.kind === x.kind));
    play(q);
    jump(Math.max(0, q.indexOf(x)));
    open("");
  }
  function view(x: Media) {
    route("#/item/" + x.id);
  }
  const groupKey = (x: Media) =>
    x.kind === "tv" && x.show ? x.lib + ":" + x.show : "item:" + x.id;
  const cards = visible;
  const total = key ? pages[0]?.total || 0 : cards.length;
  const keyFor = (x: Media) => (aggregate ? groupKey(x) : String(x.id));
  const selectionKeys = new Set(selection);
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
        toggle={() => {
          rememberGroups((old) => ({ ...old, [key]: x.members || [x.id] }));
          setSelection(
            selectionKeys.has(key)
              ? (selection || []).filter((k) => k !== key)
              : [...selectionKeys, key],
          );
        }}
        start={(x) => start(x, list ? visible : undefined)}
        view={view}
        user={user}
        save={save}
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
    const x = target || m;
    edit(
      g || { kind, id: 0, name: "", items: x && side === "add" ? [x.id] : [] },
    );
    open("list");
    menu(false);
  }
  const eps = m ? episodes(items, m) : [];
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
  const matchingIds = () =>
    api<{ keys: string[]; groups: Record<string, number[]>; ids: number[] }>(
      "items",
      { ...JSON.parse(key), idsOnly: true },
    );
  async function playAll(random = false) {
    let q = [...visible];
    if (key) {
      try {
        const { ids } = await matchingIds();
        q = (await api<{ items: Media[] }>("selected", { ids })).items;
      } catch (e) {
        fail((e as Error).message);
        return;
      }
    }

    if (random)
      for (let i = q.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [q[i], q[j]] = [q[j], q[i]];
      }
    if (q.length) start(q[0], q);
  }
  const playing = queue[index];
  return (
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
      <header>
        <button
          aria-label="菜单"
          onClick={() =>
            matchMedia("(max-width:900px)").matches
              ? menu(!nav)
              : update({ ...prefs, collapsed: !prefs.collapsed })
          }
        >
          <Menu />
        </button>
        {panel && (
          <button aria-label="主页" onClick={() => navigate("home")}>
            <Home />
          </button>
        )}
        <button className="brand" onClick={() => navigate("home")}>
          {logo()}
        </button>
        <InstantSearch
          key={location.hash}
          query={query}
          view={view}
          submit={results}
        />
        <div className="spacer" />
        {user.admin && (
          <>
            <button
              aria-label="实时活动"
              className="pulse"
              onClick={() => settingsPage("状态 — 面板")}
            >
              <Activity />
              {(!!sessions.length || scan?.running) && (
                <b>{sessions.length || "•"}</b>
              )}
            </button>
            <button
              aria-label="服务器设置"
              className={panel && panel !== "profile" ? "active" : ""}
              onClick={() =>
                settingsPage(
                  panel && panel !== "profile" ? "" : "VPlayw Web — 常规",
                )
              }
            >
              <Wrench />
            </button>
          </>
        )}
        <UserMenu
          data={data}
          save={save}
          go={(p) =>
            p === "profile" || p.includes(" — ") ? settingsPage(p) : open(p)
          }
        />
      </header>
      {alert}
      {nav && (
        <button
          className="shade"
          aria-label="收起导航"
          onClick={() => menu(false)}
        />
      )}
      <aside className={nav ? "visible" : ""}>
        {panel && panel !== "profile" ? (
          <SettingsNav data={data} page={panel} go={settingsPage} />
        ) : (
          <>
            <button
              className={page === "home" ? "active" : ""}
              onClick={() => navigate("home")}
            >
              <Home />
              主页
            </button>
            <h3>
              媒体库
              {user.admin && (
                <button aria-label="添加媒体库" onClick={() => addLibrary()}>
                  <Plus />
                </button>
              )}
            </h3>
            {libs.map((l) => {
              const Icon = icons[l.kind];
              return (
                <div key={l.id} className="libRow">
                  <button
                    className={library === l ? "active" : ""}
                    onClick={() => navigate("lib" + l.id)}
                  >
                    <Icon />
                    {l.name}
                  </button>
                  {user.admin && (
                    <LibraryMenu lib={l} save={save} edit={addLibrary} />
                  )}
                </div>
              );
            })}
            {(["collection", "playlist"] as const).map((k) => (
              <div key={k}>
                <h3>
                  {groupLabel(k)}
                  <button
                    aria-label={"新建" + groupLabel(k)}
                    onClick={() => addList(k)}
                  >
                    <Plus />
                  </button>
                </h3>
                {lists
                  .filter((g) => g.kind === k)
                  .map((g) => (
                    <button
                      key={g.id}
                      className={list === g ? "active" : ""}
                      onClick={() => navigate("list" + g.id)}
                    >
                      {k === "collection" ? <Layers /> : <ListMusic />}
                      {g.name}
                    </button>
                  ))}
              </div>
            ))}
          </>
        )}
      </aside>
      <main>
        {panel === "profile" ? (
          <Profile
            data={data}
            save={save}
            account={() => settingsPage("用户 — 账号")}
            hour12={prefs.time === "12"}
            view={view}
          />
        ) : panel ? (
          <SettingsPage
            key={panel}
            page={panel}
            data={data}
            save={save}
            sessions={sessions}
            prefs={prefs}
            update={update}
            library={addLibrary}
            list={addList}
            profile={() => settingsPage("profile")}
          />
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
                      <button onClick={() => act(m, "add")}>
                        <Plus />
                        添加到
                      </button>
                      {user.admin && (
                        <button onClick={() => act(m, "edit")}>编辑资料</button>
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
                                  id: eps.find((x) => x.season === season)?.id,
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
                        m.show || m.title,
                        eps.filter((x) => x.season === season),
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
              <>
                {hero ? (
                  <div
                    className="hero"
                    style={{
                      backgroundImage:
                        "linear-gradient(90deg,#101115ee,#10111588 48%,transparent),linear-gradient(transparent 68%,#10111599),url(" +
                        cover(hero, true) +
                        ")",
                    }}
                  >
                    <small>
                      {resumable(hero) ? "继续观看" : "最近添加"}　/　
                      {kinds[hero.kind]} {code(hero)}
                    </small>
                    <h1>{hero.title}</h1>
                    <p>
                      {[
                        hero.year,
                        hero.genre,
                        hero.artist,
                        hero.duration ? clock(hero.duration) : "",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                    <div className="actions">
                      {buttons(hero)}
                      <button onClick={() => view(hero)}>查看详情</button>
                    </div>
                  </div>
                ) : (
                  <div className="empty">
                    <LibraryBig size={48} />
                    <h1>{scan?.running ? "正在扫描媒体" : "你的私人影院"}</h1>
                    <p>
                      {user.admin
                        ? "添加电影、剧集、音乐或照片目录，扫描后会在这里显示。"
                        : "当前没有可观看的内容。"}
                    </p>
                    {user.admin && (
                      <button className="gold" onClick={() => addLibrary()}>
                        <FolderPlus />
                        添加媒体库
                      </button>
                    )}
                  </div>
                )}
                {libs.length > 0 && (
                  <div className="actions shortcuts">
                    {libs.map((l) => (
                      <button key={l.id} onClick={() => navigate("lib" + l.id)}>
                        <Library />
                        {l.name}
                      </button>
                    ))}
                  </div>
                )}
                {rows.map((a, i) =>
                  row(["继续观看", "下一集", "最近添加"][i], a, i < 2),
                )}
              </>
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
                      setSelection(null);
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
                        exit={() => setSelection(null)}
                        selectAll={() => {
                          if (!key) {
                            rememberGroups(
                              Object.fromEntries(
                                cards.map((x) => [keyFor(x), [x.id]]),
                              ),
                            );
                            setSelection(cards.map(keyFor));
                          } else
                            void matchingIds()
                              .then((r) => {
                                rememberGroups(r.groups);
                                setSelection(r.keys);
                              })
                              .catch((e) => fail(e.message));
                        }}
                        count={selectionKeys.size}
                        ids={[...selectionKeys].flatMap(
                          (k) => allGroups[k] || [],
                        )}
                      />
                    )}
                    <Filters
                      year={year}
                      pixels={pixels}
                      setYear={setYear}
                      setPixels={setPixels}
                      multi={!!selection}
                      toggleMulti={() => setSelection(selection ? null : [])}
                      {...{
                        library,
                        query,
                        grouped,
                        groupByShow: (value: boolean) => {
                          groupByShow(value);
                          setSelection(null);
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
                      total={total}
                      rangeTo={rangeTo}
                      get={(i) =>
                        key
                          ? pages[Math.floor(i / size)]?.items[i % size]
                          : cards[i]
                      }
                      render={(x) => card(x, false, aggregate, "grid")}
                    />
                    {!visible.length && (
                      <p role="status">
                        {key && !pages[0]
                          ? "正在加载媒体…"
                          : scan?.running && library && !query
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
        <MetadataEditor
          item={selected}
          series={batch}
          save={save}
          close={() => open("")}
        />
      ) : (
        side && (
          <Drawers
            data={{ ...data, items }}
            save={save}
            side={side}
            close={() => open("")}
            navigate={navigate}
            lib={lib}
            m={selected}
            group={group}
            edit={edit}
            addList={addList}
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
              play([]);
              setTimeout(load, 500);
            }}
            next={queue[index + 1] ? () => jump(index + 1) : undefined}
            prev={index ? () => jump(index - 1) : undefined}
          />
        </Suspense>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
