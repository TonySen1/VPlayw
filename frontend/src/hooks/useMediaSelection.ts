import { useState, useEffect, useRef } from "react";
import { api, type Media } from "../model";

export function useMediaSelection(
  key: string,
  aggregate: boolean,
  fail: (message: string) => void,
) {
  const [selection, setSelection] = useState<string[] | null>(null);
  const selectionRequest = useRef<AbortController | null>(null);
  const [allGroups, rememberGroups] = useState<Record<string, number[]>>({});
  useEffect(() => {
    rememberGroups({});
    setSelection((old) => (old ? [] : null));
    return () => selectionRequest.current?.abort();
  }, [key]);
  const groupKey = (x: Media) =>
    x.kind === "tv" && x.show ? x.lib + ":" + x.show : "item:" + x.id;
  const keyFor = (x: Media) => (aggregate ? groupKey(x) : String(x.id));
  const selectionKeys = new Set(selection);
  const matchingIds = (signal?: AbortSignal) =>
    api<{ keys: string[]; groups: Record<string, number[]>; ids: number[] }>(
      "items",
      { ...JSON.parse(key), idsOnly: true },
      false,
      signal,
    );

  function toggle(x: Media) {
    const key = keyFor(x);
    selectionRequest.current?.abort();
    rememberGroups((old) => ({ ...old, [key]: x.members || [x.id] }));
    setSelection(
      selectionKeys.has(key)
        ? (selection || []).filter((k) => k !== key)
        : [...selectionKeys, key],
    );
  }
  function selectAll(cards: Media[]) {
    selectionRequest.current?.abort();
    const cancel = new AbortController();
    selectionRequest.current = cancel;
    if (!key) {
      rememberGroups(Object.fromEntries(cards.map((x) => [keyFor(x), [x.id]])));
      setSelection(cards.map(keyFor));
    } else
      void matchingIds(cancel.signal)
        .then((r) => {
          if (cancel.signal.aborted) return;
          rememberGroups(r.groups);
          setSelection(r.keys);
        })
        .catch((e) => {
          if (!cancel.signal.aborted) fail(e.message);
        });
  }
  function toggleMulti() {
    selectionRequest.current?.abort();
    setSelection(selection ? null : []);
  }
  function clearSelection() {
    selectionRequest.current?.abort();
    setSelection(null);
  }
  return {
    selection,
    clearSelection,
    selectAll,
    toggleMulti,
    toggle,
    selectionKeys,
    keyFor,
    matchingIds,
    selectedIds: [...selectionKeys].flatMap((k) => allGroups[k] || []),
  };
}
