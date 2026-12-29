import { useRef, useState, useLayoutEffect, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import {
  cover,
  genreTags,
  displayTitle,
  code,
  kinds,
  type Media,
} from "./model";

export function Rail({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState([false, false]);
  useLayoutEffect(() => {
    const el = ref.current!;
    const check = () =>
      setEdges([
        el.scrollLeft > 1,
        el.scrollWidth - el.clientWidth - el.scrollLeft > 1,
      ]);
    const observer = new ResizeObserver(check);
    observer.observe(el);
    el.addEventListener("scroll", check);
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", check);
    };
  }, [children]);
  function move(direction: number) {
    const el = ref.current!;
    el.scrollBy({
      left: direction * el.clientWidth * 0.9,
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : "smooth",
    });
  }
  return (
    <div className="shelf">
      <div
        className={
          "rail" + (edges[0] ? " fadeStart" : "") + (edges[1] ? " fadeEnd" : "")
        }
        ref={ref}
      >
        {children}
      </div>
      {edges[0] && (
        <button aria-label="上一页" onClick={() => move(-1)}>
          <ChevronLeft />
        </button>
      )}
      {edges[1] && (
        <button className="forward" aria-label="下一页" onClick={() => move(1)}>
          <ChevronRight />
        </button>
      )}
    </div>
  );
}

function Synopsis({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [expanded, toggle] = useState(false);
  const [overflow, set] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current!;
    if (expanded) return;
    const observer = new ResizeObserver(() =>
      set(el.scrollHeight > el.clientHeight + 1),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [expanded, text]);
  return (
    <div>
      <p ref={ref} className={expanded ? "" : "clamped"}>
        {text}
      </p>
      {overflow && (
        <button className="moreText" onClick={() => toggle(!expanded)}>
          {expanded ? "收起" : "展开全部"}
        </button>
      )}
    </div>
  );
}

export function Details({
  m,
  admin,
  children,
  actions,
  related,
}: {
  m: Media;
  admin: boolean;
  children: ReactNode;
  actions: ReactNode;
  related: (q: string) => void;
}) {
  const [full, show] = useState(false);
  const cast = m.cast || [];
  const specs = [
    m.width && m.height ? m.width + " × " + m.height : "",
    m.codec,
    m.bitrate ? (m.bitrate / 1e6).toFixed(2) + " Mbps" : "",
    m.audio.length + " 音轨",
    m.subs.length + " 字幕",
  ];
  return (
    <>
      <div
        className="hero detail"
        style={{
          backgroundImage:
            "linear-gradient(95deg,#101217fa,#101217df 46%,#10121799),url(" +
            cover(m, true) +
            ")",
        }}
      >
        <img decoding="async" className="keyArt" src={cover(m)} alt="" />
        <div className="facts">
          <small>
            {[
              kinds[m.kind],
              m.year,
              m.age != null ? m.age + "+" : "",
              m.height ? m.height + "p" : "",
            ]
              .filter(Boolean)
              .join(" · ")}
            {genreTags(m.genre).map((x, i) => (
              <button key={i} className="credit" onClick={() => related(x)}>
                {x}
              </button>
            ))}{" "}
          </small>
          <h1>{m.show || displayTitle(m)}</h1>
          {m.kind === "tv" && (
            <strong>
              {code(m)} · {displayTitle(m)}
            </strong>
          )}
          {actions}
          {m.overview && <Synopsis text={m.overview} />}
          {(m.artist || m.album || m.director) && (
            <span>
              {[m.artist, m.album].filter(Boolean).join(" · ")}
              {m.director && (
                <>
                  {" "}
                  导演{" "}
                  {m.director
                    .split(/[,，、/]+/)
                    .map((x) => x.trim())
                    .filter(Boolean)
                    .map((x, i) => (
                      <button
                        key={i}
                        className="credit"
                        onClick={() => related(x)}
                      >
                        {x}
                      </button>
                    ))}
                </>
              )}
            </span>
          )}
        </div>
      </div>
      <details className="mediaInfo">
        <summary>文件与媒体信息</summary>{" "}
        <div className="technical">
          {specs.filter(Boolean).map((x) => (
            <span key={x}>{x}</span>
          ))}
        </div>
        {admin && m.path && (
          <small className="sourcePath" title={m.path}>
            {m.path}
          </small>
        )}
      </details>
      {children}{" "}
      {cast.length > 0 && (
        <section>
          <h2>演职员</h2>
          <div className="cast">
            {(full ? cast : cast.slice(0, 12)).map((name, i) => (
              <button className="credit" key={i} onClick={() => related(name)}>
                {name}
              </button>
            ))}
            {cast.length > 12 && (
              <button className="moreText" onClick={() => show(!full)}>
                {full ? "收起" : "展开全部 " + cast.length + " 位"}
              </button>
            )}
          </div>
        </section>
      )}
    </>
  );
}
