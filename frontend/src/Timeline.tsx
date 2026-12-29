import {
  useState,
  useEffect,
  useImperativeHandle,
  useRef,
  type Ref,
  type PointerEvent,
} from "react";
import { api, chapterAt, clock, type Media, type Chapter } from "./model";

export type TimelineHandle = { sync: (time: number) => void };
export function Timeline({
  ref,
  m,
  chapters,
  seek,
  music,
}: {
  ref: Ref<TimelineHandle>;
  m: Media;
  chapters: Chapter[];
  seek: (value: number) => void;
  music: boolean;
}) {
  const [time, tick] = useState(m.pos);
  const [bubble, hover] = useState<{ left: number; time: number }>();
  const dragging = useRef(false);
  const pending = useRef(0);
  const pointer = useRef(0);
  useImperativeHandle(
    ref,
    () => ({
      sync(t) {
        cancelAnimationFrame(pending.current);
        pending.current = requestAnimationFrame(() => {
          if (!dragging.current) tick(t);
        });
      },
    }),
    [],
  );
  useEffect(
    () => () => {
      cancelAnimationFrame(pending.current);
      cancelAnimationFrame(pointer.current);
    },
    [],
  );
  function hint(e: PointerEvent<HTMLInputElement>) {
    const input = e.currentTarget,
      clientX = e.clientX;
    cancelAnimationFrame(pointer.current);
    pointer.current = requestAnimationFrame(() => {
      const rect = input.getBoundingClientRect();
      const left = Math.max(0, Math.min(rect.width, clientX - rect.left));
      hover({ left, time: (left / rect.width) * m.duration });
    });
  }
  function clear() {
    cancelAnimationFrame(pointer.current);
    hover(undefined);
  }
  const hoveredChapter = bubble && chapters[chapterAt(chapters, bubble.time)];
  type Sheet = {
    disabled?: boolean;
    failed?: boolean;
    key: string;
    frames: { time: number; x: number; y: number }[];
  };
  const [sheet, preview] = useState<Sheet>();
  const hovering = !!bubble;
  useEffect(() => {
    if (music || !hovering || sheet) return;
    const cancel = new AbortController();
    let timer = 0;
    function poll() {
      api<Sheet>("trickplay", { id: m.id }, false, cancel.signal)
        .then((x) => {
          if (cancel.signal.aborted) return;
          if (x.failed) return;
          if (x.disabled || x.frames) preview(x);
          else timer = window.setTimeout(poll, 1800);
        })
        .catch(() => {});
    }
    poll();
    return () => {
      cancel.abort();
      clearTimeout(timer);
    };
  }, [hovering, sheet, m.id, music]);
  const frame =
    bubble && sheet?.frames?.filter((f) => f.time <= bubble.time).at(-1);
  return (
    <>
      {" "}
      {music && <span className="elapsed">{clock(time)}</span>}
      <div className="timeline">
        {chapters.map(
          ({ start }) =>
            start > 0 &&
            start < m.duration && (
              <i
                key={start}
                className="chapterTick"
                aria-hidden="true"
                style={{ left: (100 * start) / m.duration + "%" }}
              />
            ),
        )}
        {bubble && (
          <output
            style={{
              textAlign: "center",
              left:
                frame || hoveredChapter
                  ? "clamp(85px," + bubble.left + "px,100% - 85px)"
                  : "clamp(44px," + bubble.left + "px,100% - 44px)",
            }}
          >
            {frame && sheet && (
              <span
                className="previewFrame"
                style={{
                  display: "block",
                  width: 160,
                  height: 90,
                  backgroundImage:
                    "url(/preview/" + m.id + "/" + sheet.key + ")",
                  backgroundPosition: "-" + frame.x + "px -" + frame.y + "px",
                }}
              />
            )}
            {hoveredChapter && (
              <span className="chapterHint">{hoveredChapter.title}</span>
            )}
            {clock(bubble.time)}
          </output>
        )}
        <input
          aria-label="进度"
          className="progressTrack"
          onPointerLeave={() => {
            if (!dragging.current) clear();
          }}
          onPointerMove={hint}
          type="range"
          value={time}
          min={0}
          max={m.duration || 1}
          onChange={(e) => tick(+e.target.value)}
          onPointerDown={(e) => {
            dragging.current = true;
            hint(e);
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerCancel={() => {
            dragging.current = false;
            clear();
          }}
          onPointerUp={(e) => {
            dragging.current = false;
            clear();
            seek(+e.currentTarget.value);
          }}
          onKeyUp={(e) => {
            if (
              [
                "ArrowUp",
                "ArrowDown",
                "ArrowLeft",
                "ArrowRight",
                "Home",
                "End",
              ].includes(e.key)
            )
              seek(+e.currentTarget.value);
          }}
        />
      </div>
      {music ? (
        <span className="duration">{clock(m.duration)}</span>
      ) : (
        <span className="timeReadout">
          <span className="elapsed">{clock(time)}</span> /{" "}
          <span className="duration">{clock(m.duration)}</span>
        </span>
      )}
    </>
  );
}
