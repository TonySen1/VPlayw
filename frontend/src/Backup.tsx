import { useEffect, useState } from "react";
import { api } from "./model";
type Entry = { name: string; size: number; time: number };
export default function Backup() {
  const [files, set] = useState<Entry[]>(),
    [art, include] = useState(false),
    [file, pick] = useState<File>(),
    [mode, choose] = useState("merge"),
    [pending, confirm] = useState(""),
    [busy, lock] = useState(false),
    [note, report] = useState("");
  const full = file?.name.toLowerCase().endsWith(".db");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    api<Entry[]>("backups")
      .then(set)
      .catch((e) => report(e.message))
      .finally(() => setLoading(false));
  }, []);
  async function run(action: string, name?: string) {
    let reloading = false;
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
        reloading = true;
        setTimeout(() => location.reload(), 3000);
        return;
      }
      set(
        await api<Entry[]>("backups", {
          action: action === "delete" ? "delete" : "create",
          name,
          config: action === "config",
          art,
        }),
      );
      report(action === "delete" ? "已删除" : "已创建备份");
    } catch (e) {
      report((e as Error).message);
    } finally {
      if (!reloading) lock(false);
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
    <fieldset
      disabled={busy || loading}
      style={{ border: 0, padding: 0, minWidth: 0 }}
    >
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
      <label className="backupFile">
        <strong>选择备份文件</strong>
        <span>{file?.name || "支持 .db 或 .json"}</span>
        <input
          className="visually-hidden"
          type="file"
          accept=".db,.json"
          onChange={(e) => {
            pick(e.target.files?.[0]);
            confirm("");
            choose(
              e.target.files?.[0]?.name.toLowerCase().endsWith(".db")
                ? "replace"
                : "merge",
            );
          }}
        />
      </label>
      {full && (
        <p>
          完整备份仅支持覆盖恢复。现有用户、设置和媒体记录将被替换，多余数据会被移除。
        </p>
      )}
      <div className="actions">
        <select
          disabled={full}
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
      <p role="status">{note || (busy ? "正在处理…" : "")}</p>
      <h2>历史备份</h2>
      {loading ? (
        <div role="status" className="skeleton">
          正在获取备份…
        </div>
      ) : !files ? (
        <small>未能获取备份列表</small>
      ) : (
        !files.length && <small>暂无备份</small>
      )}
      {files?.map((x) => (
        <div className="backupRow" key={x.name}>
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
