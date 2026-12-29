import { Avatar } from "./Profile";
import { useState, useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  ChevronDown,
  UserRound,
  Settings,
  Users,
  Keyboard,
  LogOut,
  ArrowLeftRight,
  Ellipsis,
} from "lucide-react";
import type { Data, Lib, Save } from "./model";
export function Popup({
  label,
  children,
  trigger,
  title,
  cls = "",
}: {
  label: string;
  children: ReactNode;
  trigger?: ReactNode;
  title?: string;
  cls?: string;
}) {
  const [anchor, show] = useState<HTMLButtonElement>();
  const popup = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!anchor) return;
    const node = popup.current!;
    function align() {
      const r = anchor!.getBoundingClientRect();
      const w = node.offsetWidth;
      const left =
        cls === "identity" || cls === "cardMenu" ? r.right - w : r.left;
      node.style.left = Math.max(8, Math.min(innerWidth - w - 8, left)) + "px";
      const below = innerHeight - r.bottom - 12,
        above = r.top - 12;
      const up = below < Math.min(320, node.scrollHeight) && above > below;
      node.style.maxHeight = Math.max(0, up ? above : below) + "px";
      node.style.top = up ? "auto" : r.bottom + 4 + "px";
      node.style.bottom = up ? innerHeight - r.top + 4 + "px" : "auto";
    }
    align();
    node
      .querySelector<HTMLElement>("input,button:not(:disabled)")
      ?.focus({ preventScroll: true });
    window.addEventListener("resize", align);
    const outside = (e: Event) => {
      if (
        !anchor.contains(e.target as Node) &&
        !node.contains(e.target as Node)
      )
        show(undefined);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        show(undefined);
        anchor.focus();
      }
    };
    window.addEventListener("pointerdown", outside);
    window.addEventListener("keydown", esc, true);
    window.addEventListener("scroll", outside, true);
    return () => {
      window.removeEventListener("resize", align);
      window.removeEventListener("pointerdown", outside);
      window.removeEventListener("keydown", esc, true);
      window.removeEventListener("scroll", outside, true);
    };
  }, [anchor, cls]);
  return (
    <>
      <button
        title={title ?? label}
        aria-label={label}
        aria-expanded={!!anchor}
        className={"more " + cls}
        onClick={(e) => show(anchor ? undefined : e.currentTarget)}
      >
        {trigger || <Ellipsis />}
      </button>
      {anchor &&
        createPortal(
          <div
            className="popup"
            ref={popup}
            onClick={(e) => {
              if ((e.target as Element).closest("button")) {
                anchor.focus({ preventScroll: true });
                show(undefined);
              }
            }}
          >
            {children}
          </div>,
          document.body,
        )}
    </>
  );
}
export function LibraryMenu({
  lib,
  save,
  edit,
}: {
  lib: Lib;
  save: Save;
  edit: (l: Lib) => void;
}) {
  return (
    <Popup label={lib.name + " 操作"}>
      <button onClick={() => save("scan", { id: lib.id })}>扫描库</button>
      <button onClick={() => edit(lib)}>编辑库设置</button>
    </Popup>
  );
}
export function UserMenu({
  data,
  go,
  save,
}: {
  data: Data;
  go: (p: string) => void;
  save: Save;
}) {
  const { user } = data;
  return (
    <Popup
      label="用户菜单"
      title={user.name}
      cls="identity"
      trigger={
        <>
          <Avatar user={user} />
          <ChevronDown />
        </>
      }
    >
      <div className="person">
        <Avatar user={user} size={64} />
        <strong>{user.name}</strong>
        <small>{user.admin ? "管理员" : "家庭成员"}</small>
      </div>
      <button onClick={() => go("profile")}>
        <UserRound />
        查看用户资料
      </button>
      <button onClick={() => go("用户 — 账号")}>
        <Settings />
        账号设置
      </button>
      <button onClick={() => go("用户 — 家庭成员")}>
        <Users />
        家庭成员
      </button>
      <button onClick={() => go("keys")}>
        <Keyboard />
        键盘快捷键
      </button>
      <hr />
      <button onClick={() => go("switch")}>
        <ArrowLeftRight />
        切换用户
      </button>
      <button onClick={() => save("logout")}>
        <LogOut />
        登出
      </button>
    </Popup>
  );
}

export function Keys() {
  return (
    <>
      {Object.entries({
        "/": "搜索",
        Esc: "关闭或返回",
        Space: "播放 / 暂停",
        "← →": "后退 / 前进 10 秒",
        "↑ ↓": "调节音量",
        F: "全屏",
        M: "静音",
        "Shift + N": "下一集",
      }).map(([key, hint]) => (
        <p className="keys" key={key}>
          <kbd>{key}</kbd>
          {hint}
        </p>
      ))}
    </>
  );
}
