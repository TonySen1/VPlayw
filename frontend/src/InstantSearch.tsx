import { useState, useRef, useEffect } from "react";
import { Search, X } from "lucide-react";
import { api, displayTitle, kinds, cover, type Media } from "./model";

export function InstantSearch({
  query,
  view,
  submit,
}: {
  query: string;
  view: (x: Media) => void;
  submit: (q: string) => void;
}) {
  const [draft, set] = useState(query),
    [open, toggle] = useState(false),
    [index, select] = useState(-1);
  const root = useRef<HTMLDivElement>(null);
  const visible = open && !!draft.trim();
  const [failed, fail] = useState(false),
    [attempt, retry] = useState(0);
  const [total, count] = useState<number>();
  const [items, show] = useState<Media[]>([]);
  useEffect(() => {
    if (!visible) return;
    fail(false);
    show([]);
    count(undefined);
    select(-1);
    const cancel = new AbortController();
    const timer = setTimeout(
      () =>
        api<{ items: Media[]; total: number }>(
          "search",
          { q: draft.trim(), grouped: true, limit: 8, include_facets: false },
          false,
          cancel.signal,
        )
          .then((x) => {
            if (!cancel.signal.aborted) {
              show(x.items);
              count(x.total);
            }
          })
          .catch(() => {
            if (!cancel.signal.aborted) fail(true);
          }),
      180,
    );
    return () => {
      clearTimeout(timer);
      cancel.abort();
    };
  }, [draft, visible, attempt]);
  const rows = Object.keys(kinds)
    .flatMap((kind) => items.filter((x) => x.kind === kind))
    .slice(0, 8);
  function close() {
    toggle(false);
    select(-1);
  }
  function choose(item?: Media) {
    close();
    if (item) view(item);
    else submit(draft.trim());
  }
  useEffect(() => {
    if (index >= 0)
      root.current
        ?.querySelector('[aria-selected="true"]')
        ?.scrollIntoView({ block: "nearest" });
  }, [index]);
  return (
    <div
      className="search"
      ref={root}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) close();
      }}
    >
      <Search />
      <input
        placeholder="搜索片名、演员、专辑…"
        role="combobox"
        aria-label="搜索"
        aria-expanded={visible}
        aria-controls="matches"
        aria-activedescendant={index >= 0 ? "hit-" + index : undefined}
        value={draft}
        onChange={(e) => {
          show([]);
          count(undefined);
          set(e.target.value);
          toggle(true);
          select(-1);
        }}
        onFocus={() => toggle(true)}
        onClick={() => toggle(true)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") {
            e.stopPropagation();
            close();
            if (!visible) {
              set("");
              e.currentTarget.blur();
            }
          }
          if (e.key === "Enter" && draft.trim()) {
            e.preventDefault();
            choose(visible ? rows[index] : undefined);
          }
          if (["ArrowDown", "ArrowUp"].includes(e.key) && draft.trim()) {
            e.preventDefault();
            toggle(true);
            if (rows.length)
              select(
                e.key === "ArrowDown"
                  ? (index + 1) % rows.length
                  : index <= 0
                    ? rows.length - 1
                    : index - 1,
              );
          }
        }}
      />
      {draft ? (
        <button
          aria-label="清空"
          onClick={() => {
            set("");
            close();
            if (query) submit("");
          }}
        >
          <X />
        </button>
      ) : (
        <kbd>/</kbd>
      )}
      {visible && (
        <div className="suggest" onMouseDown={(e) => e.preventDefault()}>
          <div role="listbox" id="matches">
            {rows.map((x, i) => (
              <div key={x.id}>
                {rows[i - 1]?.kind !== x.kind && (
                  <strong>{kinds[x.kind]}</strong>
                )}
                <button
                  role="option"
                  id={"hit-" + i}
                  aria-selected={index === i}
                  onClick={() => choose(x)}
                >
                  <img src={cover(x)} alt="" />
                  <span>
                    {x.show || displayTitle(x)}
                    <small>
                      {[x.year, kinds[x.kind]].filter(Boolean).join(" · ")}
                    </small>
                  </span>
                </button>
              </div>
            ))}
          </div>
          {failed ? (
            <div role="status">
              搜索失败<button onClick={() => retry((n) => n + 1)}>重试</button>
            </div>
          ) : total === undefined ? (
            <p role="status">正在搜索…</p>
          ) : !total ? (
            <p role="status">没有匹配的媒体</p>
          ) : (
            <button className="allHits" onClick={() => choose()}>
              查看全部 {total} 条结果
            </button>
          )}
        </div>
      )}
    </div>
  );
}
