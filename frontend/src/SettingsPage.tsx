import { Avatar, AvatarControls } from "./Profile";
import { useEffect, useState } from "react";
import { Account, fields } from "./Panels";
import {
  api,
  clock,
  cover,
  deviceName,
  defaults,
  type Data,
  type Save,
  type Session,
  type Lib,
  type Group,
  type Prefs,
} from "./model";
import { Backup, CacheStats } from "./Backup";
export const sections = [
  ["用户", ["账号", "家庭成员", "片单"]],
  ["VPlayw Web", ["常规", "质量", "播放器"]],
  ["状态", ["面板", "警告"]],
  ["设置", ["常规", "元数据代理", "资料库", "转码器"]],
  ["管理", ["媒体库", "备份与恢复", "故障排除"]],
] as const;
export function SettingsNav({
  data,
  page,
  go,
}: {
  data: Data;
  page: string;
  go: (s: string) => void;
}) {
  return (
    <>
      {sections.slice(0, data.user.admin ? 5 : 2).map(([title, links], i) => (
        <div key={title}>
          {i === 2 && <strong className="server">{data.settings.name}</strong>}
          <h3>{i ? title : data.user.name}</h3>
          {links.map((name) => {
            const key = title + " — " + name;
            return (
              <button
                className={key === page ? "active" : ""}
                key={key}
                onClick={() => go(key)}
              >
                {name}
              </button>
            );
          })}
        </div>
      ))}
    </>
  );
}
type Props = {
  data: Data;
  save: Save;
  page: string;
  sessions: Session[];
  prefs: Prefs;
  update: (x: Prefs) => void;
  library: (x?: Lib) => void;
  list: (k: Group["kind"], g?: Group) => void;
  profile: () => void;
};
type Option = [string, string, string, Array<number | string>?, boolean?];
const options: Record<string, Option[]> = {
  "VPlayw Web — 常规": [
    ["remember", "记住上次访问页面", "下次打开时返回上一次浏览的媒体库。"],
    ["time", "时间显示", "用于最近观看和登录信息。", ["12", "24"]],
  ],
  质量: [
    [
      "quality",
      "流媒体质量",
      "自动模式优先使用浏览器直接播放。",
      ["auto", "direct", "original", "1080p", "720p", "480p"],
    ],
    ["fallback", "自动回退转码", "直接播放失败时尝试 HLS。"],
  ],
  播放器: [
    ["speed", "播放倍速", "新播放会话使用此速度。", [0.75, 1, 1.25, 1.5, 2]],
    ["volume", "默认音量", "范围为 0 到 100。"],
    ["autoplay", "自动播放下一集", "每集结束后倒计时 5 秒。"],
    [
      "subtitleLanguage",
      "首选字幕语言",
      "自动选择匹配的文本字幕，优先使用外挂字幕。",
      ["off", "zh", "en"],
    ],
    ["subsize", "字幕字号", "适用于文本字幕。", ["小", "中", "大"]],
  ],
  "设置 — 常规": [
    ["name", "服务器名称", "显示在应用标题与媒体库中。"],
    ["language", "元数据语言", "更改后将重新抓取元数据。", ["zh-CN", "en-US"]],
    ["days", "登录有效期（天）", "允许 1 到 365 天。", undefined, true],
  ],
  资料库: [
    ["trickplay", "进度条画面预览", "首次悬停时在后台生成缩略图。"],
    ["watch", "自动监听文件变化", "网络挂载可配合定时扫描。"],
    ["interval", "扫描间隔（分钟）", "允许 1 到 1440 分钟。"],
    [
      "defaultAge",
      "未识别分级的最低年龄",
      "仅影响没有分级的内容。",
      [0, 8, 12, 16, 18],
    ],
  ],
  转码器: [
    [
      "quality",
      "默认画质",
      "不支持直接播放时使用。",
      ["original", "1080p", "720p", "480p"],
    ],
    [
      "hardware",
      "硬件加速",
      "硬件失败时自动切换软件。",
      ["software", "vaapi", "nvenc", "qsv"],
    ],
    ["maxTranscodes", "最大并发转码数", "允许 1 到 24 路。", undefined, true],
    [
      "preset",
      "编码预设",
      "越快的预设占用越少 CPU。",
      ["ultrafast", "veryfast", "fast"],
      true,
    ],
    ["timeout", "空闲回收（秒）", "允许 10 到 86400 秒。", undefined, true],
  ],
};
export function SettingsPage({
  data,
  save,
  page,
  sessions,
  prefs,
  update,
  library,
  list,
  profile,
}: Props) {
  const [advanced, toggle] = useState(false),
    [diag, set] = useState<Record<string, string>>({}),
    [note, notify] = useState("");
  const [section, name] = page.split(" — "),
    web = section === "VPlayw Web";
  const config: Record<string, string | number | boolean> = web
    ? prefs
    : data.settings;
  const controls = options[page] || options[name];
  useEffect(() => {
    if (name !== "故障排除") return;
    const refresh = () =>
      api<Record<string, string>>("diagnostics")
        .then(set)
        .catch((e) => notify(e.message));
    refresh();
    const timer = setInterval(refresh, 30000);
    return () => clearInterval(timer);
  }, [name]);
  useEffect(() => {
    const t = setTimeout(() => notify(""), 3000);
    return () => clearTimeout(t);
  }, [note]);
  return (
    <div className="settingsPage">
      <h1>{page}</h1>
      {name === "备份与恢复" && <Backup />}
      {name === "资料库" && <CacheStats />}
      {controls?.some((o) => o[4]) && (
        <button className="advanced" onClick={() => toggle(!advanced)}>
          {advanced ? "隐藏" : "显示"}高级选项
        </button>
      )}
      {web && name === "常规" && (
        <p>VPlayw Web {data.version} · 界面语言 简体中文</p>
      )}
      {controls && (
        <form
          key={page + String(prefs.remember) + prefs.density}
          onSubmit={(e) => {
            const values = fields(e),
              patch: Record<string, string | number | boolean> = {};
            for (const [key, , , , adv] of controls) {
              if (adv && !advanced) continue;
              patch[key] =
                typeof config[key] === "number"
                  ? Number(values[key])
                  : typeof config[key] === "boolean"
                    ? !!values[key]
                    : values[key];
            }
            if (web) {
              update({ ...prefs, ...patch });
              notify("浏览器偏好已保存");
            } else save("settings", patch);
          }}
        >
          {controls.map(([key, label, hint, choices, adv]) =>
            adv && !advanced ? null : typeof config[key] === "boolean" ? (
              <label key={key} className="inlineSetting">
                <span>
                  <input
                    type="checkbox"
                    name={key}
                    defaultChecked={!!config[key]}
                  />
                  {label}
                </span>
                <small>{hint}</small>
              </label>
            ) : (
              <label key={key}>
                {label}
                {choices ? (
                  <select name={key} defaultValue={String(config[key])}>
                    {choices.map((x) => (
                      <option key={x} value={x}>
                        {(
                          {
                            auto: "自动",
                            off: "关闭",
                            zh: "优先中文",
                            en: "优先英语",
                            direct: "直接播放",
                            original: "原画质（自动直传/转码）",
                            software: "软件编码 (CPU)",
                            vaapi: "VAAPI (Linux 核显)",
                            nvenc: "NVENC (NVIDIA)",
                            qsv: "QSV (Intel)",
                            ultrafast: "极速 (ultrafast)",
                            veryfast: "均衡推荐 (veryfast)",
                            fast: "高画质 (fast)",
                            "zh-CN": "简体中文 (zh-CN)",
                            "en-US": "English (en-US)",
                            ...(key === "time"
                              ? { "12": "12 小时制", "24": "24 小时制" }
                              : {}),
                          } as Record<string, string>
                        )[x] || x}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    required
                    name={key}
                    type={typeof config[key] === "number" ? "number" : "text"}
                    min={key === "volume" ? 0 : 1}
                    max={key === "volume" ? 100 : undefined}
                    defaultValue={String(config[key])}
                  />
                )}
                <small>{hint}</small>
              </label>
            ),
          )}
          <footer>
            <button className="gold">保存修改</button>
            {web && name === "常规" && (
              <button
                type="button"
                onClick={() => {
                  update({
                    ...prefs,
                    collapsed: false,
                    density: defaults.density,
                    remember: false,
                  });
                  localStorage.removeItem("vp.page");
                  notify("已重置布局");
                }}
              >
                重置自定义布局
              </button>
            )}
          </footer>
        </form>
      )}
      {name === "账号" && (
        <>
          <div className="profileCard">
            <Avatar user={data.user} size={88} />
            <div className="personInfo">
              <h2>{data.user.name}</h2>
              <div className="badges">
                <span>{data.user.admin ? "管理员" : "家庭成员"}</span>
                <span>最高分级 {data.user.age} 岁</span>
              </div>
              <AvatarControls user={data.user} save={save} />
            </div>
            <button onClick={profile}>查看用户资料</button>
          </div>
          <p>
            当前登录有效至{" "}
            {new Date(data.expires * 1000).toLocaleString("zh-CN", {
              hour12: prefs.time === "12",
            })}{" "}
            · HttpOnly Cookie
          </p>
          <h2>登录名称</h2>
          <form onSubmit={(e) => save("rename", fields(e))}>
            <label>
              用户名
              <input required name="name" defaultValue={data.user.name} />
              <small>使用新名称登录，观看进度不变。</small>
            </label>
            <button className="gold">保存修改</button>
          </form>
          <h2>安全 · {data.user.admin ? "密码" : "PIN"}</h2>{" "}
          <form
            onSubmit={(e) =>
              save(data.user.admin ? "password" : "pin", fields(e))
            }
          >
            <label>
              当前密码或 PIN
              <input required type="password" name="current" />
            </label>
            <label>
              {data.user.admin ? "新密码" : "新 PIN"}
              <input required type="password" name="password" />
              <small>
                {data.user.admin ? "至少 8 位" : "4 位数字"}
                ，保存后其他登录会话失效。
              </small>
            </label>
            <button className="gold">保存修改</button>
          </form>
        </>
      )}
      {name === "家庭成员" && <Account data={data} save={save} />}
      {name === "片单" && (
        <>
          <div className="actions">
            <button onClick={() => list("collection")}>新建合集</button>
            <button onClick={() => list("playlist")}>新建播放列表</button>
          </div>
          {data.lists.map((g) => (
            <button key={g.id} onClick={() => list(g.kind, g)}>
              {g.name} · {g.items.length} 项
            </button>
          ))}
        </>
      )}
      {name === "面板" && (
        <>
          <h2>实时活动 · {sessions.length}</h2>
          {!sessions.length && <p>暂无播放会话</p>}
          {sessions.map((s) => (
            <section className="sessionCard" key={s.sid}>
              <img
                className="sessionPoster"
                src={cover(s)}
                width={48}
                height={72}
                alt=""
              />
              <div className="sessionInfo">
                <div className="sessionLine">
                  <strong>{s.title}</strong>
                  <span className="mode" data-mode={s.mode}>
                    {s.mode}
                    {s.encoder && " · " + s.encoder}
                    {s.fallback && "（已回退）"}
                  </span>
                </div>
                <p>
                  {s.user} ·{" "}
                  <span className="device" title={s.device}>
                    {deviceName(s.device)}
                  </span>
                </p>
                <progress
                  value={s.pos || 0}
                  max={s.duration || 1}
                  aria-label="播放进度"
                />
                <div className="sessionLine">
                  <small>
                    {clock(s.pos || 0)} / {clock(s.duration || 0)} ·{" "}
                    {(s.bitrate / 1e6).toFixed(2)} Mbps
                  </small>
                  <button
                    className="secondary"
                    onClick={() => save("stop", { sid: s.sid }, true)}
                  >
                    终止播放
                  </button>
                </div>
              </div>
            </section>
          ))}
        </>
      )}
      {name === "警告" && (
        <>
          <p>
            {data.scan?.running
              ? "扫描中"
              : "最近扫描 " + data.scan?.count + " 项"}{" "}
            · {data.scan?.warnings.length} 条警告
          </p>
          <button className="secondary" onClick={() => save("scan")}>
            立即扫描
          </button>
          {data.scan?.warnings.map((x, i) => (
            <p key={i}>{x}</p>
          ))}
        </>
      )}
      {name === "元数据代理" && (
        <form
          onSubmit={(e) => {
            const v = fields(e);
            save("settings", { tmdb: v.clear ? "" : v.key || undefined });
          }}
        >
          <label>
            TMDB v3 API Key · {data.tmdb ? "已配置" : "未配置"}
            <input name="key" type="password" />
            <small>留空保留当前密钥，移除后仅使用本地资料。</small>
          </label>
          <label className="choice">
            <input type="checkbox" name="clear" />
            移除密钥
          </label>
          <button className="gold">保存修改</button>
        </form>
      )}
      {name === "媒体库" && (
        <>
          <button className="gold" onClick={() => library()}>
            新增媒体库
          </button>
          {data.libs.map((l) => (
            <section key={l.id}>
              <h2>{l.name}</h2>
              <p>{l.roots.join(" · ")}</p>
              <div className="actions">
                <button onClick={() => library(l)}>编辑路径 / 删除</button>
                <button
                  className="secondary"
                  onClick={() => save("scan", { id: l.id })}
                >
                  扫描库
                </button>
              </div>
            </section>
          ))}
        </>
      )}
      {name === "故障排除" && (
        <>
          <p>
            {diag.gpu} · {diag.encoders}
            <br />
            VPlayw {diag.version} · {diag.os} / {diag.arch} · FFmpeg{" "}
            {diag.ffmpeg}
          </p>
          <p>
            媒体库 {diag.libs} · 条目 {diag.items} · 图片缓存 {diag.cache}
          </p>
          <small>
            扫描结束时自动清理超过一小时且无引用的图片。重建保留锁定字段和自定义图片。
          </small>
          <button className="secondary" onClick={() => save("rebuild")}>
            重建全库元数据
          </button>
        </>
      )}
      {note && <div className="toast">{note}</div>}
    </div>
  );
}
