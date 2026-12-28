import { useEffect, useState } from "react";
import { api } from "./model";
type Entry = { name: string; size: number; time: number };
export function Backup() {
  const [files, set] = useState<Entry[]>([]),
    [art, include] = useState(false),
    [file, pick] = useState<File>(),
    [mode, choose] = useState("merge"),
    [pending, confirm] = useState(""),
    [busy, lock] = useState(false),
    [note, report] = useState("");
  useEffect(() => {
    api<Entry[]>("backups")
      .then(set)
      .catch((e) => report(e.message));
  }, []);
  async function run(action: string, name?: string) {
    lock(true);
    report("");
    confirm("");
    try {
      if (action === "restore" && file) {
        const res = await fetch("/backup/" + mode, {
          method: "POST",
          body: file,
        });
        const result = await res.json();
        if (!res.ok) throw Error(result.error || "恢复失败");
        report("校验通过，已恢复。安全快照 " + result.snapshot);
        setTimeout(() => location.reload(), 3000);
        return;
      } else report(action === "delete" ? "已删除" : "已创建备份");
      set(
        await api<Entry[]>("backups", {
          action: action === "delete" ? "delete" : "create",
          name,
          config: action === "config",
          art,
        }),
      );
    } catch (e) {
      report((e as Error).message);
    } finally {
      lock(false);
    }
  }
  function risk(key: string, label: string, act: () => void) {
    return pending === key ? (
      <span className="actions">
        <strong>
          {key === "restore"
            ? "将修改当前资料，恢复前会自动备份。"
            : "删除后无法找回。"}
        </strong>
        <button onClick={act}>确认{label}</button>
        <button onClick={() => confirm("")}>取消</button>
      </span>
    ) : (
      <button onClick={() => confirm(key)}>{label}</button>
    );
  }
  return (
    <fieldset disabled={busy} style={{ border: 0, padding: 0, minWidth: 0 }}>
      <h2>在线备份</h2>
      <p>
        完整备份包含用户凭据和数据库，请妥善保管。配置包只包含设置、库路径、片单和观看进度，适用于相同用户及媒体编号。
      </p>
      <label className="inlineSetting">
        <span>
          <input
            type="checkbox"
            checked={art}
            onChange={(e) => include(e.target.checked)}
          />{" "}
          包含自定义头像和海报
        </span>
      </label>
      <div className="actions">
        <button className="gold" onClick={() => run("create")}>
          创建完整备份
        </button>
        <button onClick={() => run("config")}>创建 JSON 配置包</button>
      </div>
      <h2>上传恢复</h2>
      <input
        type="file"
        accept=".db,.json"
        onChange={(e) => {
          pick(e.target.files?.[0]);
          confirm("");
          choose(
            e.target.files?.[0]?.name.endsWith(".db") ? "replace" : "merge",
          );
        }}
      />
      <div className="actions">
        <select
          aria-label="导入方式"
          value={mode}
          onChange={(e) => {
            choose(e.target.value);
            confirm("");
          }}
        >
          <option value="merge">合并配置（同编号更新）</option>
          <option value="replace">覆盖恢复（移除多余数据）</option>
        </select>
        {file && risk("restore", "恢复", () => run("restore"))}
      </div>
      <p role="status">{busy ? "正在处理…" : note}</p>
      <h2>历史备份</h2>
      {!files.length && <small>暂无备份</small>}
      {files.map((x) => (
        <div className="actions" key={x.name}>
          <span title={x.name}>
            {x.name.startsWith("before")
              ? "恢复前快照"
              : x.name.endsWith(".db")
                ? "完整备份"
                : "配置包"}{" "}
            · {new Date(x.time * 1000).toLocaleString()} ·{" "}
            {(x.size / 1024 / 1024).toFixed(2)} MB
          </span>
          <a className="secondary" download href={"/backup/" + x.name}>
            下载
          </a>
          {risk(x.name, "删除", () => run("delete", x.name))}
        </div>
      ))}
    </fieldset>
  );
}
export function CacheStats() {
  const [stats, set] = useState<{ count: number; bytes: number }>();
  useEffect(() => {
    api<{ count: number; bytes: number }>("previewStats")
      .then(set)
      .catch(() => {});
  }, []);
  return stats ? (
    <p>
      预览缓存 · {stats.count} 部 · {(stats.bytes / 1048576).toFixed(1)} MB
    </p>
  ) : null;
}
