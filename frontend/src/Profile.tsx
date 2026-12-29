import { useState } from "react";
import { Camera, Check, ChevronRight, Settings, Trash2 } from "lucide-react";
import {
  clock,
  displayTitle,
  code,
  cover,
  type Data,
  type Media,
  type User,
  type Save,
} from "./model";
export function Avatar({ user, size = 32 }: { user: User; size?: number }) {
  const style = {
    width: size,
    height: size,
    fontSize: Math.max(13, Math.round(size * 0.4)),
  };
  return user.avatar ? (
    <img
      alt=""
      className="avatar"
      style={style}
      src={"/asset/avatar/" + user.id + "?v=" + user.avatar}
    />
  ) : (
    <b aria-hidden="true" className="avatar" style={style}>
      {Array.from(user.name)[0]?.toUpperCase()}
    </b>
  );
}
export function AvatarControls({ user, save }: { user: User; save: Save }) {
  const [error, fail] = useState(""),
    [busy, setBusy] = useState(false);
  async function upload(file?: File) {
    if (!file) return;
    if (
      file.size > 5242880 ||
      !["image/png", "image/jpeg", "image/webp"].includes(file.type)
    ) {
      fail("请选择不超过 5 MB 的 JPG、PNG 或 WebP 图片");
      return;
    }
    fail("");
    setBusy(true);
    try {
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1]);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      await save("avatar", { id: user.id, data }, true);
    } catch {
      fail("无法读取图片");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="actions avatarActions">
      <label>
        <Camera size={16} />
        {busy ? "正在上传…" : "上传头像"}
        <input
          disabled={busy}
          aria-label="上传头像"
          type="file"
          accept="image/jpeg,image/png,image/webp"
          onChange={(e) => {
            void upload(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
      </label>
      {user.avatar && (
        <button
          disabled={busy}
          onClick={() => save("avatar", { id: user.id, clear: true }, true)}
        >
          <Trash2 />
          移除头像
        </button>
      )}
      {error && <small>{error}</small>}
    </div>
  );
}
export function Profile({
  data,
  save,
  account,
  view,
  hour12,
}: {
  data: Data;
  save: Save;
  account: () => void;
  view: (x: Media) => void;
  hour12: boolean;
}) {
  const { user, items, lists } = data;
  const recent =
    data.recent ??
    items
      .filter((x) => x.updated)
      .sort((a, b) => b.updated - a.updated)
      .slice(0, 20);
  const totals = data.totals ?? [
    items.filter((x) => x.kind === "movie" && x.watched).length,
    items.filter((x) => x.kind === "tv" && x.watched).length,
    items.filter((x) => x.pos && !x.watched).length,
    lists.length,
  ];
  return (
    <div className="profilePage">
      <h2>用户资料</h2>
      <div className="profileCard">
        <Avatar user={user} size={88} />
        <div className="personInfo">
          <h1>{user.name}</h1>
          <div className="badges">
            <span>{user.admin ? "管理员" : "家庭成员"}</span>
            <span>最高分级 {user.age} 岁</span>
          </div>
          <AvatarControls user={user} save={save} />
        </div>
        <button onClick={account}>
          <Settings />
          账号设置
        </button>
      </div>
      <div className="stats">
        {["已看电影", "已看单集", "正在观看", "合集与播放列表"].map(
          (label, i) => (
            <div key={label}>
              <strong>{totals[i]}</strong>
              <small>{label}</small>
            </div>
          ),
        )}
      </div>
      <h2>最近观看</h2>
      {!recent.length && <p>暂无观看记录</p>}
      {recent.map((x) => (
        <button key={x.id} className="historyRow" onClick={() => view(x)}>
          <img alt="" loading="lazy" decoding="async" src={cover(x)} />
          <span>
            {[x.show, displayTitle(x)].filter(Boolean).join(" · ")}
            {!x.title.toUpperCase().includes(code(x)) && " " + code(x)}
          </span>
          {x.watched ? (
            <small className="done">
              <Check />
              已看
            </small>
          ) : (
            <small>
              {clock(x.pos)} / {clock(x.duration)}
              <progress max={x.duration || 1} value={x.pos} />
            </small>
          )}
          <time>
            {new Date(x.updated * 1000).toLocaleString("zh-CN", { hour12 })}
          </time>
          <ChevronRight />
        </button>
      ))}
    </div>
  );
}
