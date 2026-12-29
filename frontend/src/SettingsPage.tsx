import { Avatar, AvatarControls } from "./Profile";
import { useEffect, useRef, useState } from "react";
import { Account, fields } from "./Panels";
import {
  api,
  clock,
  cover,
  deviceName,
  defaults,
  streamQualities,
  type Data,
  type Save,
  type Lib,
  type Group,
  type Prefs,
} from "./model";
import { lazy, Suspense } from "react";
import { CacheStats } from "./CacheStats";
import { Loading } from "./Loading";
import { useActivity } from "./hooks/useActivity";
const Backup = lazy(() => import("./Backup"));
type Props = {
  data: Data;
  save: Save;
  page: string;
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
      ["auto", "direct", ...streamQualities],
    ],
    [
      "hdrDirect",
      "原画直传 HDR",
      "默认关闭，SDR 屏幕优先由服务器做 HDR 色调映射；开启后允许浏览器直传 HDR 原画以降低服务器负载。",
    ],
    ["fallback", "自动回退转码", "直接播放失败时尝试 HLS。"],
  ],
  播放器: [
    ["speed", "播放倍速", "新播放会话使用此速度。", [0.75, 1, 1.25, 1.5, 2]],
    ["volume", "默认音量", ""],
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
    ["quality", "默认画质", "不支持直接播放时使用。", streamQualities],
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
export default function SettingsPage({
  data,
  save,
  page,
  prefs,
  update,
  library,
  list,
  profile,
}: Props) {
  const [advanced, toggle] = useState(false),
    [diag, set] = useState<Record<string, string | number>>(),
    [note, notify] = useState("");
  const [section, name] = page.split(" — "),
    web = section === "VPlayw Web";
  const config: Record<string, string | number | boolean> = web
    ? prefs
    : data.settings;
  const controls = options[page] || options[name];
  const [probing, setProbing] = useState(name === "故障排除");
  const [probe, requestProbe] = useState(0);
  const lastProbe = useRef(0);
  useEffect(() => {
    if (name !== "故障排除") return;
    const cancel = new AbortController();
    setProbing(true);
    const refresh = probe !== lastProbe.current;
    lastProbe.current = probe;
    api<Record<string, string | number>>(
      "diagnostics",
      { refresh },
      false,
      cancel.signal,
    )
      .then((x) => {
        if (!cancel.signal.aborted) set(x);
      })
      .catch((e) => {
        if (!cancel.signal.aborted) notify(e.message);
      })
      .finally(() => {
        if (!cancel.signal.aborted) setProbing(false);
      });
    return () => cancel.abort();
  }, [name, probe]);
  useEffect(() => {
    const t = setTimeout(() => notify(""), 3000);
    return () => clearTimeout(t);
  }, [note]);
  return (
    <div className="settingsPage">
      <h1>{page}</h1>
      {name === "备份与恢复" && (
        <Suspense fallback={<Loading />}>
          <Backup />
        </Suspense>
      )}
      {name === "资料库" && <CacheStats />}
      {controls?.some((o) => o[4]) && (
        <button
          className="advanced"
          role="switch"
          aria-checked={advanced}
          onClick={() => toggle(!advanced)}
        >
          <i />
          显示高级选项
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
                {hint && <small>{hint}</small>}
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
                {hint && <small>{hint}</small>}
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
      {page === "设置 — 常规" && data.user.admin && <PlexSettings />}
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
          <ActivityPanel save={save} />
        </>
      )}
      {name === "警告" && (
        <>
          <p>
            {!data.scan?.running && !data.scan?.warnings.length
              ? "扫描已空闲，未发现警告"
              : [
                  data.scan?.running
                    ? "扫描中"
                    : "最近扫描 " + data.scan?.count + " 项",
                  (data.scan?.warnings.length ?? 0) + " 条警告",
                ].join(" · ")}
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
          {probing ? (
            <div className="diag skeleton" role="status">
              正在检测系统环境…
            </div>
          ) : diag ? (
            <dl className="diag">
              {Object.entries({
                version: "VPlayw",
                os: "操作系统",
                arch: "架构",
                ffmpeg: "FFmpeg",
                gpu: "图形设备",
                encoders: "编码器",
                libs: "媒体库",
                items: "条目",
                cache: "图片缓存（张）",
              }).map(([key, label]) => (
                <div key={key}>
                  <dt>{label}</dt>
                  <dd>{diag[key] ?? "未知"}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p>无法获取检测结果，请重试。</p>
          )}
          <button
            className="secondary"
            disabled={probing}
            onClick={() => requestProbe((n) => n + 1)}
          >
            {probing ? "正在检测…" : "重新检测"}
          </button>
          <small className="maintenanceHelp">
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

function ActivityPanel({ save }: { save: Save }) {
  const sessions = useActivity();
  return (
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
                {s.bitrate === null && s.encoder === "VAAPI"
                  ? "CQP"
                  : `${((s.bitrate ?? 0) / 1e6).toFixed(2)} Mbps`}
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
  );
}

type PlexConfig = { enabled: boolean; includeVideo: boolean; token: string };

function PlexSettings() {
  const [config, setConfig] = useState<PlexConfig>();
  const [busy, setBusy] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    api<PlexConfig>("plexSettings", {}, false, controller.signal)
      .then(setConfig)
      .catch(() => {
        if (!controller.signal.aborted) setMessage("读取失败，请刷新重试");
      });
    return () => controller.abort();
  }, []);

  async function update(patch: {
    enabled?: boolean;
    includeVideo?: boolean;
    rotate?: boolean;
  }) {
    setBusy(true);
    setMessage("");
    try {
      setConfig(await api<PlexConfig>("plexSettings", patch));
      setConfirmReset(false);
      setMessage(
        patch.rotate ? "Token 已生成，请更新 Homepage 配置" : "设置已保存",
      );
    } catch {
      setMessage("保存失败，请重试");
    } finally {
      setBusy(false);
    }
  }

  async function copy(text: string) {
    try {
      if (navigator.clipboard) await navigator.clipboard.writeText(text);
      else {
        const field = document.createElement("textarea");
        field.value = text;
        document.body.append(field);
        try {
          field.select();
          if (!document.execCommand("copy")) throw Error();
        } finally {
          field.remove();
        }
      }
      setMessage("已复制");
    } catch {
      setMessage("复制失败，请手动选择配置中的文字复制");
    }
  }

  const yaml = `- 媒体:
    - VPlayw:
        widget:
          type: plex
          url: "${location.origin}"
          key: "${config?.token || "请先生成 Token"}"`;
  return (
    <section className="plexSettings">
      <h2>Homepage / Plex 兼容接口</h2>
      <small>
        只读 Token 仅供 Homepage 查询播放会话数、媒体库名称和数量。请妥善保管。
      </small>
      {config ? (
        <>
          <label className="inlineSetting">
            <input
              type="checkbox"
              role="switch"
              checked={config.enabled}
              disabled={busy || !config.token}
              onChange={(e) => update({ enabled: e.target.checked })}
            />
            启用兼容接口
          </label>
          <label className="inlineSetting">
            <input
              type="checkbox"
              checked={config.includeVideo}
              disabled={busy}
              onChange={(e) => update({ includeVideo: e.target.checked })}
            />
            将普通视频库（video）计入 Movies 统计
          </label>
          <div className="actions">
            {confirmReset ? (
              <>
                <span>重置将立即停用旧 Token。</span>
                <button
                  disabled={busy}
                  onClick={() => update({ rotate: true })}
                >
                  确认重置
                </button>
                <button disabled={busy} onClick={() => setConfirmReset(false)}>
                  取消
                </button>
              </>
            ) : (
              <button
                className="secondary"
                disabled={busy}
                onClick={() =>
                  config.token
                    ? setConfirmReset(true)
                    : update({ rotate: true })
                }
              >
                {config.token ? "重置" : "生成"}只读 Token
              </button>
            )}
            {config.token && (
              <button disabled={busy} onClick={() => copy(config.token)}>
                复制 Token
              </button>
            )}
          </div>
          <strong>services.yaml</strong>
          <textarea aria-label="services.yaml" readOnly rows={8} value={yaml} />
          <small>
            请确认 Homepage 能访问示例中的服务器地址。媒体库类型变更可能需等待
            Homepage 缓存刷新。
          </small>
          <button
            className="secondary"
            disabled={busy || !config.token}
            onClick={() => copy(yaml)}
          >
            复制配置
          </button>
        </>
      ) : (
        !message && <small>正在读取设置…</small>
      )}
      <small role="status">{message}</small>
    </section>
  );
}
