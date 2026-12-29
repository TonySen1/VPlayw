import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { api, type Session, type User } from "../model";

const ActivityContext = createContext<Session[]>([]);
export function useActivity() {
  return useContext(ActivityContext);
}

export function ActivityBadge({ running }: { running?: boolean }) {
  const sessions = useActivity();
  return sessions.length || running ? <b>{sessions.length || "•"}</b> : null;
}

export function ActivityProvider({
  user,
  panel,
  children,
}: {
  user: User;
  panel: string;
  children: ReactNode;
}) {
  const [sessions, active] = useState<Session[]>([]);
  useEffect(() => {
    if (!user.admin) {
      active([]);
      return;
    }
    let controller: AbortController | undefined;
    function poll(event?: Event) {
      if (document.hidden) {
        controller?.abort();
        controller = undefined;
        return;
      }
      if (controller && !event) return;
      controller?.abort();
      const next = new AbortController();
      controller = next;
      void api<Session[]>("activity", {}, false, next.signal)
        .then((rows) => {
          if (!next.signal.aborted)
            active((old) =>
              JSON.stringify(old) === JSON.stringify(rows) ? old : rows,
            );
        })
        .catch(() => {})
        .finally(() => {
          if (controller === next) controller = undefined;
        });
    }
    poll();
    document.addEventListener("visibilitychange", poll);
    window.addEventListener("activitychange", poll);
    const id = setInterval(poll, panel === "状态 — 面板" ? 2000 : 6000);
    return () => {
      clearInterval(id);
      controller?.abort();
      document.removeEventListener("visibilitychange", poll);
      window.removeEventListener("activitychange", poll);
    };
  }, [user.id, user.admin, panel]);

  return <ActivityContext value={sessions}>{children}</ActivityContext>;
}
