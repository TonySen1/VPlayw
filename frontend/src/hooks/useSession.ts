import { useEffect, useEffectEvent, useRef, useState } from "react";
import { api, type Data } from "../model";

export function useSession(onReset: () => void) {
  const [data, set] = useState<Data>(),
    [setup, init] = useState<boolean>(),
    [error, fail] = useState("");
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
    onReset();
    set(undefined);
    history.replaceState(null, "", "#/home");
    init(false);

    fail("");
  };
  const locked = useEffectEvent(reset);
  useEffect(() => {
    window.addEventListener("locked", locked);
    fetch("/api/status")
      .then((r) => r.json())
      .then((s) => {
        init(s.setup);
        if (s.authenticated) void load();
      })
      .catch(() => fail("无法连接服务器"));
    return () => window.removeEventListener("locked", locked);
  }, []);

  return { data, set, setup, error, fail, load, reset, generation };
}
