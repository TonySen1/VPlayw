import type { ReactNode } from "react";
import {
  Activity,
  Film,
  Tv,
  Music,
  Images,
  Plus,
  Home,
  Menu,
  Layers,
  ListMusic,
  Wrench,
} from "lucide-react";
import type { Data, Media, Group, Lib, Save, Prefs } from "./model";
import { fields } from "./Panels";
import { SettingsNav } from "./SettingsNav";
import { InstantSearch } from "./InstantSearch";
import { UserMenu, LibraryMenu } from "./UserMenu";
import { ActivityBadge } from "./hooks/useActivity";

export const icons = { movie: Film, tv: Tv, music: Music, photo: Images };
export const groupLabel = (k: string) =>
  k === "collection" ? "合集" : "播放列表";
const logo = (name = "VPlayw") => (
  <div className="logo">
    <i />
    {name}
  </div>
);

export function Login({
  setup,
  save,
  alert,
}: {
  setup?: boolean;
  save: Save;
  alert: ReactNode;
}) {
  return (
    <main className="gate">
      {logo()}
      {setup !== undefined && (
        <form
          className="login"
          onSubmit={(e) => save(setup ? "setup" : "login", fields(e))}
        >
          <h1>{setup ? "创建管理员" : "欢迎回来"}</h1>
          <p>
            {setup
              ? "设置首个账户，开始整理你的媒体库。"
              : "使用管理员密码或家庭成员 PIN 登录。"}
          </p>
          <label>
            用户名
            <input
              name="name"
              placeholder="输入用户名"
              required
              autoComplete="username"
            />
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
          <button className="gold">{setup ? "创建并进入" : "登录"}</button>
        </form>
      )}
      {alert}
    </main>
  );
}

type NavigationProps = {
  data: Data;
  save: Save;
  alert: ReactNode;
  nav: boolean;
  menu: (show: boolean) => void;
  prefs: Prefs;
  update: (prefs: Prefs) => void;
  page: string;
  panel: string;
  query: string;
  library?: Lib;
  list?: Group;
  navigate: (page: string) => void;
  settingsPage: (page: string) => void;
  open: (side: string) => void;
  addLibrary: (lib?: Lib) => void;
  addList: (kind: Group["kind"]) => void;
  view: (media: Media) => void;
  results: (query: string, lib?: number) => void;
};

export function Navigation({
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
}: NavigationProps) {
  const { user, scan, libs, lists } = data;
  return (
    <>
      {" "}
      <header>
        <button
          aria-label="菜单"
          onClick={() =>
            matchMedia("(width < 900px)").matches
              ? menu(!nav)
              : update({ ...prefs, collapsed: !prefs.collapsed })
          }
        >
          <Menu />
        </button>
        <button
          aria-label="VPlayw 主页"
          className="brand"
          onClick={() => navigate("home")}
        >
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
              <ActivityBadge running={scan?.running} />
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
          className="shade navShade"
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
              className={!panel && !query && page === "home" ? "active" : ""}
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
              const Icon = icons[l.kind] ?? Film;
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
    </>
  );
}
