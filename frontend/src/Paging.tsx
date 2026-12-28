import { useState, useRef, useEffect, type ReactNode } from "react";
import { api, type Media } from "./model";
type Page = { items: Media[]; total: number; facets: Media[] };
export const size = 100;
export function usePages(
  key: string,
  version: unknown,
  fail: (s: string) => void,
) {
  const [range, rangeTo] = useState([0, 1]);
  const [pages, put] = useState<Record<number, Page>>({});
  const pending = useRef(new Set<number>());
  const request = useRef(new AbortController());
  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    pending.current.clear();
    put({});
    rangeTo([0, 1]);
    return () => controller.abort();
  }, [key, version]);
  useEffect(() => {
    if (!key) return;
    const signal = request.current.signal;
    const expired = Object.keys(pages)
      .map(Number)
      .filter((i) => i > 0 && (i < range[0] - 1 || i > range[1] + 1));
    if (expired.length) {
      for (const i of expired) pending.current.delete(i);
      put((old) => {
        const next = { ...old };
        for (const i of expired) delete next[i];
        return next;
      });
    }
    const args = JSON.parse(key);
    for (let i = 0; i <= range[1]; i++) {
      if (i > 0 && (i < range[0] || !pages[0] || i * size >= pages[0].total))
        continue;
      if (pending.current.has(i)) continue;
      pending.current.add(i);
      const page = i;
      api<Page>(
        args.q ? "search" : "items",
        { ...args, limit: size, offset: i * size },
        false,
        signal,
      )
        .then((result) => {
          if (!signal.aborted) put((old) => ({ ...old, [page]: result }));
        })
        .catch((e) => {
          if (!signal.aborted) {
            pending.current.delete(page);
            fail(e.message);
          }
        });
    }
  }, [key, range, pages, version, fail]);
  return { pages, rangeTo };
}
export function VirtualGrid({
  total,
  get,
  render,
  rangeTo,
}: {
  total: number;
  get: (i: number) => Media | undefined;
  render: (x: Media) => ReactNode;
  rangeTo: React.Dispatch<React.SetStateAction<number[]>>;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [bounds, update] = useState({
    first: 0,
    last: 24,
    height: 340,
    cols: 1,
  });
  useEffect(() => {
    const grid = root.current!;
    let frame = 0;
    function measure() {
      frame = 0;
      const style = getComputedStyle(grid),
        cols = style.gridTemplateColumns.split(" ").length || 1;
      const width =
        (grid.clientWidth - (cols - 1) * parseFloat(style.columnGap)) / cols;
      const height = Math.ceil(width * 1.5) + 78;
      const top = -grid.getBoundingClientRect().top;
      const first = Math.max(0, Math.floor(top / height) - 3) * cols,
        last = Math.min(
          total,
          Math.max(1, Math.ceil((top + innerHeight) / height) + 3) * cols,
        );
      update((prev) =>
        prev.first === first &&
        prev.last === last &&
        prev.height === height &&
        prev.cols === cols
          ? prev
          : { first, last, height, cols },
      );
      const start = Math.max(0, Math.floor(first / size) - 1),
        end = Math.ceil(last / size);
      rangeTo((old) =>
        old[0] === start && old[1] === end ? old : [start, end],
      );
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(measure);
    }
    const observer = new ResizeObserver(schedule);
    observer.observe(grid);
    window.addEventListener("scroll", schedule, { passive: true });
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", schedule);
      cancelAnimationFrame(frame);
    };
  }, [total, rangeTo]);
  const { first, last, height, cols } = bounds;
  return (
    <div
      ref={root}
      className="grid"
      style={{
        paddingTop: Math.floor(first / cols) * height,
        paddingBottom: Math.max(0, Math.ceil((total - last) / cols)) * height,
        gridAutoRows: height,
        rowGap: 0,
      }}
    >
      {Array.from(
        { length: Math.max(0, Math.min(last, total) - first) },
        (_, n) => {
          const x = get(first + n);
          return x ? render(x) : <div key={"pending" + n} />;
        },
      )}
    </div>
  );
}
