import {
  useState,
  useRef,
  useEffect,
  useEffectEvent,
  type ReactNode,
} from "react";
import { api, type Media } from "./model";
type Page = { items: Media[]; total: number; facets: Media[] };
export const size = 100;
export function usePages(
  key: string,
  version: unknown,
  revision: number,
  fail: (s: string) => void,
) {
  const [range, rangeTo] = useState([0, 1]);
  type Pages = Record<number, Page>;
  const [cache, put] = useState<{
    key: string;
    version: unknown;
    revision: number;
    pages: Pages;
  }>();
  const cachedPages = useEffectEvent((): Pages =>
    cache?.key === key &&
    cache.version === version &&
    cache.revision === revision
      ? cache.pages
      : {},
  );
  useEffect(() => {
    rangeTo((old) => (old[0] === 0 && old[1] === 1 ? old : [0, 1]));
    put(undefined);
  }, [key]);
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    const { signal } = controller;
    const args = JSON.parse(key);
    const cached = cachedPages();
    const [start, end] = range;
    const fetchPage = (i: number) =>
      cached[i] ??
      api<Page>(
        args.q ? "search" : "items",
        { ...args, limit: size, offset: i * size },
        false,
        signal,
      );

    // Keep the previous window mounted until totals and visible rows agree.
    async function refresh() {
      const first = await fetchPage(0);
      if (signal.aborted) return;
      const pages: Pages = { 0: first };
      const requests = [];
      for (
        let i = Math.max(1, start - 1);
        i <= end + 1 && i * size < first.total;
        i++
      ) {
        if (cached[i]) pages[i] = cached[i];
        else if (i >= start && i <= end) {
          requests.push(apiPage(i));
        }
      }
      async function apiPage(i: number) {
        pages[i] = await fetchPage(i);
      }
      await Promise.all(requests);
      if (!signal.aborted) put({ key, version, revision, pages });
    }
    void refresh().catch((e) => {
      if (!signal.aborted) fail(e.message);
    });
    return () => controller.abort();
  }, [key, range, version, revision, fail]);
  const pages: Pages = cache?.key === key ? cache.pages : {};
  return { pages, rangeTo };
}
export function VirtualGrid({
  density,
  square,
  loading,
  total,
  get,
  render,
  rangeTo,
}: {
  density: string;
  square: boolean;
  loading: boolean;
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
      const height = Math.ceil(width * (square ? 1 : 1.5)) + 78;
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
  }, [total, rangeTo, square, density]);
  const { first, last, height, cols } = bounds;
  return (
    <div
      ref={root}
      className={"grid" + (square ? " square" : "")}
      aria-busy={loading}
      style={{
        paddingTop: Math.floor(first / cols) * height,
        paddingBottom: Math.max(0, Math.ceil((total - last) / cols)) * height,
        gridAutoRows: height,
        rowGap: 0,
      }}
    >
      {Array.from(
        { length: loading ? 12 : Math.max(0, Math.min(last, total) - first) },
        (_, n) => {
          const x = get(first + n);
          return x ? (
            render(x)
          ) : (
            <div className="skeleton posterSkeleton" key={"pending" + n} />
          );
        },
      )}
    </div>
  );
}
