import { useEffect, useEffectEvent, useRef } from "react";
import { api, type Data } from "../model";
import type { useSession } from "./useSession";

export function useLibrarySync(
  { data, generation, load, set, fail }: ReturnType<typeof useSession>,
  key: string,
  total: number | undefined,
  refreshGrid: () => void,
) {
  const lastCount = useRef<number | null>(null);
  useEffect(() => {
    lastCount.current = null;
  }, [data?.user.id]);
  const sync = useEffectEvent(async (signal: AbortSignal) => {
    if (!data || document.hidden) return;
    const id = generation.current;
    const { scan, count, catalogRevision } = await api<
      Pick<Data, "scan" | "catalogRevision"> & { count: number }
    >("sync", {}, false, signal);
    if (signal.aborted || id !== generation.current) return;
    // A scan may start and finish between polls without changing the count.
    const finished =
      data.scan?.running || scan?.finished !== data.scan?.finished;
    const changed =
      catalogRevision !== data.catalogRevision ||
      (lastCount.current !== null && lastCount.current !== count);
    // Refresh just the visible grid as rows arrive, including the first poll
    // after opening a library that had no results yet.
    if (
      key &&
      scan?.running &&
      (changed || (lastCount.current === null && !total))
    ) {
      refreshGrid();
    }
    if (!scan?.running && (finished || changed)) {
      if (!(await load())) return;
    } else if (JSON.stringify(scan) !== JSON.stringify(data.scan)) {
      set((d) => (d ? { ...d, scan } : d));
    }
    lastCount.current = count;
  });
  useEffect(() => {
    if (!data) return;
    const controller = new AbortController();
    let busy = false;
    const refresh = async () => {
      if (busy) return;
      busy = true;
      try {
        await sync(controller.signal);
      } catch (e) {
        if (!controller.signal.aborted) fail((e as Error).message);
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(refresh, data.scan?.running ? 2000 : 10000);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [data?.user.id, data?.scan?.running]);
}
