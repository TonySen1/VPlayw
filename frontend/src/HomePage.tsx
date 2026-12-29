import type { ReactNode } from "react";
import { Film, LibraryBig, FolderPlus } from "lucide-react";
import {
  home,
  clock,
  displayTitle,
  cover,
  resumable,
  kinds,
  type Data,
  type Media,
} from "./model";
import { icons } from "./Navigation";

type HomeProps = {
  data: Data;
  buttons: (item: Media) => ReactNode;
  view: (item: Media) => void;
  addLibrary: () => void;
  navigate: (page: string) => void;
  row: (label: string, items: Media[], wide?: boolean) => ReactNode;
};
export function HomePage({
  data,
  buttons,
  view,
  addLibrary,
  navigate,
  row,
}: HomeProps) {
  const { scan, user, libs } = data;
  const rows = home(data.items),
    hero = rows[0][0] || data.items[0];
  return (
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
            {[
              resumable(hero) ? "继续观看" : "最近添加",
              kinds[hero.kind],
              hero.kind === "tv" &&
                `第 ${hero.season} 季 第 ${hero.episode} 集`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </small>
          <h1>{hero.show || displayTitle(hero)}</h1>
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
          {libs.map((l) => {
            const Icon = icons[l.kind] ?? Film;
            return (
              <button key={l.id} onClick={() => navigate("lib" + l.id)}>
                <Icon />
                {l.name}
              </button>
            );
          })}
        </div>
      )}
      {rows.map((a, i) => row(["继续观看", "下一集", "最近添加"][i], a, i < 2))}
    </>
  );
}
