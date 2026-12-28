import { useState, useEffectEvent, useEffect, useRef } from "react";
import {
  X,
  Play,
  Pause,
  Maximize,
  Settings2,
  LayoutGrid,
  SkipForward,
  Volume2,
  VolumeX,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import Hls from "hls.js";
import {
  api,
  clock,
  chapterAt,
  chapterTime,
  type Chapter,
  code,
  cover,
  decodeSubtitle,
  hevcSupported,
  hdrDisplaySupported,
  canDirect,
  playerQualities,
  initialQuality,
  rememberSubtitle,
  restoredSubtitle,
  subtitleText,
  type Media,
  type Prefs,
} from "./model";

type Props = {
  prefs: Prefs;
  update: (next: Prefs) => void;
  item: Media;
  defaultQuality: string;
  close: () => void;
  next?: () => void;
  prev?: () => void;
};
type Source = {
  encoder?: string;
  fallback?: boolean;
  sid: string;
  url: string;
  mode: string;
};
export default function Player({
  prefs,
  update,
  item: m,
  defaultQuality,
  next,
  prev,
  close,
}: Props) {
  const music = m.kind === "music",
    photo = m.kind === "photo";
  const volume = prefs.volume / 100;
  const { muted, speed, subsize: size } = prefs;
  const [sub, setSub] = useState(() =>
    restoredSubtitle(m, prefs.subtitleLanguage),
  );
  const [quality, setQuality] = useState(() =>
    initialQuality(m, prefs.quality, defaultQuality, sub),
  );
  const [error, fail] = useState(""),
    [settings, show] = useState(false);
  const [paused, pause] = useState(true);
  const [notice, notify] = useState("");
  const [count, countdown] = useState<number | null>(null),
    [hidden, hide] = useState(false);
  const [zoom, setZoom] = useState(false);
  const [bubble, hover] = useState<{ left: number; time: number }>();
  const [chapters, setChapters] = useState<Chapter[]>(m.chapters ?? []);
  const [chapterOpen, setChapterOpen] = useState(false);
  const chapterRow = useRef<HTMLDivElement>(null);
  const chapterButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (music || photo || m.chapters) return;
    const controller = new AbortController();
    api<Chapter[]>("chapters", { id: m.id }, false, controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) setChapters(items);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [music, photo, m.id, m.chapters]);
  const [encoder, label] = useState("");
  type Sheet = {
    disabled?: boolean;
    key: string;
    frames: { time: number; x: number; y: number }[];
  };
  const [sheet, preview] = useState<Sheet>();
  const hovering = !!bubble;
  useEffect(() => {
    if (!hovering || sheet) return;
    const cancel = new AbortController();
    let timer = 0;
    function poll() {
      api<Sheet>("trickplay", { id: m.id }, false, cancel.signal)
        .then((x) => {
          if (cancel.signal.aborted) return;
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
  }, [hovering, sheet, m.id]);
  const frame =
    bubble && sheet?.frames?.filter((f) => f.time <= bubble.time).at(-1);
  const [osd, flash] = useState<{ text: string }>();
  useEffect(() => {
    if (!osd) return;
    const timer = setTimeout(() => flash(undefined), 1100);
    return () => clearTimeout(timer);
  }, [osd]);
  function adjust(value: number) {
    const v = Math.min(1, Math.max(0, value));
    update({ ...prefs, volume: Math.round(v * 100), muted: false });
    flash({ text: "音量 " + Math.round(v * 100) + "%" });
  }
  function toggleMute() {
    update({ ...prefs, muted: !muted });
    flash({ text: muted ? "音量 " + Math.round(volume * 100) + "%" : "静音" });
  }
  function skip(delta: number) {
    seek(pos.current + delta);
    flash({ text: (delta > 0 ? "+" : "") + delta + "s" });
  }
  const generated = useRef(0);
  const applySound = useEffectEvent(() => {
    if (video.current) {
      video.current.playbackRate = speed;
      video.current.volume = volume;
    }
  });
  useEffect(() => applySound(), [speed, volume]);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => notify(""), 4000);
    return () => clearTimeout(t);
  }, [notice]);
  useEffect(() => {
    if (count === null) return;
    if (!count) {
      next?.();
      return;
    }
    const t = setTimeout(() => countdown(count - 1), 1000);
    return () => clearTimeout(t);
  }, [count, next]);
  useEffect(() => {
    let timer = 0;
    const wake = () => {
      hide(false);
      clearTimeout(timer);
      if (!music && !photo && !paused && !settings && !chapterOpen)
        timer = window.setTimeout(() => hide(true), 3000);
    };
    wake();
    document.addEventListener("fullscreenchange", wake);
    window.addEventListener("pointermove", wake);
    window.addEventListener("pointerdown", wake);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("fullscreenchange", wake);
      window.removeEventListener("pointermove", wake);
      window.removeEventListener("pointerdown", wake);
    };
  }, [paused, settings, music, photo, chapterOpen]);
  const [audio, setAudio] = useState(0);
  const [mode, setMode] = useState("");
  const [local, setLocal] = useState<{ name: string; text: string }>();
  const temporary = sub === m.subs.length ? local : undefined;
  const activeLabel = temporary?.name || m.subs[sub]?.label;
  async function loadLocal(file?: File) {
    if (!file) return;
    try {
      if (
        !/\.(srt|vtt|smi|sami)$/i.test(file.name) ||
        file.size > 10 * 1024 * 1024
      )
        throw Error("请选择 10 MB 以内的 SRT、VTT、SMI 或 SAMI 字幕");
      const text = subtitleText(
        decodeSubtitle(new Uint8Array(await file.arrayBuffer())),
      );
      if (burnSub !== undefined) restart(pos.current);
      fail("");
      setLocal({ name: file.name, text });
      setDelay(0);
      setSub(m.subs.length);
    } catch (e) {
      fail((e as Error).message);
    }
  }
  const burnSub = m.subs[sub]?.bitmap ? m.subs[sub].sub_index : undefined;
  const [delay, setDelay] = useState(0);
  const shift = useRef<(seconds: number) => void>(() => {});
  const currentDelay = useEffectEvent(() => delay);
  useEffect(() => {
    shift.current(delay);
  }, [delay]);
  const [time, tick] = useState(m.pos),
    [offset, restart] = useState(m.pos);
  const [photoUrl, setPhoto] = useState("");
  const pos = useRef(m.pos),
    video = useRef<HTMLVideoElement>(null),
    box = useRef<HTMLDivElement>(null);
  const direct = quality === "direct";
  const currentChapter = chapterAt(chapters, time);
  const hoveredChapter = bubble && chapters[chapterAt(chapters, bubble.time)];
  useEffect(() => {
    if (chapterOpen)
      chapterRow.current?.children[currentChapter]?.scrollIntoView({
        block: "nearest",
        inline: "center",
      });
  }, [chapterOpen, currentChapter]);
  function pageChapters(direction: number) {
    const row = chapterRow.current;
    if (row) row.scrollBy({ left: direction * row.clientWidth * 0.9 });
  }
  const [retry, setRetry] = useState<{ id: number; previous: string }>();

  const dragging = useRef(false);
  const seek = (s: number) => {
    const t = Math.max(0, Math.min(m.duration, s));
    pos.current = t;
    tick(t);
    countdown(null);
    if (
      video.current &&
      (direct || (t >= offset && t - offset < generated.current))
    )
      video.current.currentTime = direct ? t : t - offset;
    else restart(t);
  };
  const toggle = () => {
    const v = video.current;
    if (!v) return;

    if (v.paused) void v.play().catch(() => fail("无法播放，请尝试其他画质"));
    else {
      v.pause();
      pause(true);
    }
  };
  const full = () =>
    document.fullscreenElement
      ? document.exitFullscreen()
      : box.current?.requestFullscreen();
  const handleKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.key === "Escape") {
      if (chapterOpen) {
        setChapterOpen(false);
        chapterButton.current?.focus();
      } else if (settings) show(false);
      else close();
      return;
    }
    if (
      (e.target instanceof HTMLInputElement &&
        !(
          e.target.classList.contains("volume") &&
          ["ArrowUp", "ArrowDown", "m", "M"].includes(e.key)
        )) ||
      e.target instanceof HTMLSelectElement
    )
      return;
    if (e.key === " " && !(e.target instanceof HTMLButtonElement)) {
      e.preventDefault();
      toggle();
    }
    if (e.key === "ArrowRight") {
      if (photo) next?.();
      else skip(10);
    }
    if (e.key === "ArrowLeft") {
      if (photo) prev?.();
      else skip(-10);
    }
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      adjust(volume + (e.key === "ArrowUp" ? 0.05 : -0.05));
    }
    if (e.shiftKey && e.code === "KeyN") next?.();
    if (e.key === "f") void full();
    if (e.key.toLowerCase() === "m" && !e.repeat) toggleMute();
  });
  useEffect(() => {
    const key = (e: KeyboardEvent) => handleKey(e);
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  useEffect(() => {
    const v = video.current;
    let sid = "",
      hls: Hls | undefined,
      dead = false,
      retrying = false,
      watchdog = 0,
      timer = 0;
    const stop = () => {
      if (sid) {
        void api("stop", { sid }, true).catch(() => {});
        sid = "";
      }
    };
    const report = () => {
      if (!photo && sid)
        void api("progress", { id: m.id, pos: pos.current }, true).catch(
          () => {},
        );
    };
    const leave = () => {
      report();
      stop();
    };
    generated.current = 0;
    window.addEventListener("pagehide", leave);
    fail("");
    const software = retry?.id === m.id;
    const start = async () => {
      const hdrDisplay = hdrDisplaySupported();
      const hevc =
        !software &&
        (!m.hdr || hdrDisplay) &&
        quality === "original" &&
        burnSub === undefined &&
        m.codec === "hevc" &&
        Hls.isSupported() &&
        (await hevcSupported(m));
      if (dead) return;
      return api<Source>("start", {
        id: m.id,
        quality,
        audio,
        offset,
        burnSub,
        hevc,
        hdrDisplay,
        software,
        previous: software ? retry.previous : undefined,
      });
    };
    start()
      .then((src) => {
        if (!src) return;
        sid = src.sid;
        if (dead) {
          stop();
          return;
        }
        setMode(src.mode);
        label(src.encoder || "");
        timer = window.setInterval(() => {
          if (!sid) return;
          api<Source>("beat", { sid, pos: pos.current })
            .then((x) => {
              if (!dead) {
                setMode(x.mode);
                label((x.encoder || "") + (x.fallback ? "（已回退）" : ""));
              }
            })
            .catch((e) => {
              if (!dead) {
                v?.pause();
                stop();
                fail(e.message);
                close();
              }
            });
          report();
        }, 5000);
        if (photo) {
          setPhoto(src.url);
          return;
        }
        if (!v) return;
        const recover = (message: string) => {
          if (dead || retrying) return;
          clearTimeout(watchdog);
          if (
            !direct &&
            !software &&
            ((src.mode === "Direct Stream" && m.codec === "hevc") ||
              (src.encoder && src.encoder !== "CPU"))
          ) {
            retrying = true;
            notify("播放失败，已切换至 H.264 软件转码");
            restart(pos.current);
            setRetry({ id: m.id, previous: src.sid });
          } else fail(message);
        };
        if (!direct) {
          v.onloadeddata = () => clearTimeout(watchdog);
          watchdog = window.setTimeout(() => {
            if (v.readyState < HTMLMediaElement.HAVE_CURRENT_DATA)
              recover("起播超时，请切换画质或重试");
          }, 20000);
        }
        const ready = () => {
          if (dead) return;
          applySound();
          if (direct) v.currentTime = offset;
          void v.play().catch(() => pause(true));
        };
        v.onloadedmetadata = ready;
        v.onerror = () => {
          if (dead) return;
          if (direct && !music && prefs.fallback) {
            notify("直接播放失败，已切换原画质（自动直传/转码）");
            restart(pos.current);
            setQuality("original");
          } else recover("无法解码，请在设置中切换画质");
        };
        if (!direct && Hls.isSupported()) {
          hls = new Hls({
            startPosition: 0,
            initialLiveManifestSize: 1,
            startFragPrefetch: true,
            testBandwidth: false,
            liveSyncDurationCount: 99999,
            maxBufferLength: 25,
          });
          hls.on(Hls.Events.LEVEL_LOADED, (_, data) => {
            generated.current = data.details.totalduration;
          });

          hls.on(Hls.Events.ERROR, (_, data) => {
            if (data.fatal) recover("转码中断，请切换画质或重试");
          });
          hls.loadSource(src.url);
          hls.attachMedia(v);
        } else v.src = src.url;
      })
      .catch((e) => {
        if (!dead) fail(e.message);
      });
    return () => {
      dead = true;
      clearTimeout(watchdog);
      clearInterval(timer);
      window.removeEventListener("pagehide", leave);
      leave();
      if (v) {
        v.onloadedmetadata = null;
        v.onloadeddata = null;
        v.onerror = null;
        hls?.destroy();
        v.removeAttribute("src");
        v.load();
      }
    };
  }, [m.id, quality, audio, offset, burnSub, retry]);
  useEffect(() => {
    const v = video.current;
    if (!v || sub < 0 || burnSub !== undefined) return;
    const track = document.createElement("track");
    track.kind = "subtitles";
    track.label = activeLabel || "字幕";
    const blob = temporary
      ? URL.createObjectURL(new Blob([temporary.text], { type: "text/vtt" }))
      : undefined;
    track.src = blob || "/asset/" + m.id + "/" + sub;
    track.default = true;
    track.onload = () => {
      const cues = Array.from(track.track.cues || [], (cue) => ({
        cue,
        start: cue.startTime,
        end: cue.endTime,
      }));
      shift.current = (seconds) => {
        const delta = seconds - (direct ? 0 : offset);
        for (const { cue, start, end } of cues) {
          if (end + delta <= 0) {
            if (cue.track) track.track.removeCue(cue);
            continue;
          }
          cue.startTime = Math.max(0, start + delta);
          cue.endTime = end + delta;
          if (!cue.track) track.track.addCue(cue);
        }
      };
      shift.current(currentDelay());
    };
    track.onerror = () => fail("该字幕无法转换为 WebVTT");
    v.appendChild(track);
    track.track.mode = "showing";
    return () => {
      track.onload = null;
      shift.current = () => {};
      track.remove();
      if (blob) URL.revokeObjectURL(blob);
    };
  }, [
    sub,
    offset,
    quality,
    audio,
    m.id,
    direct,
    burnSub,
    temporary,
    activeLabel,
  ]);
  return (
    <div
      className={(music ? "mini" : "cinema") + (hidden ? " quiet" : "")}
      ref={box}
    >
      {osd && (
        <div key={osd.text} className="osd" role="status">
          {osd.text}
        </div>
      )}
      {notice && <p className="notice">{notice}</p>}
      {count !== null && (
        <div className="notice actions">
          {count} 秒后自动播放下一集
          <button onClick={() => countdown(null)}>取消</button>
          <button onClick={next}>立即播放</button>
        </div>
      )}
      {photo ? (
        <>
          <div className={"photoView" + (zoom ? " original" : "")}>
            <img
              onClick={() => setZoom(!zoom)}
              className="light"
              alt={m.title}
              src={photoUrl || undefined}
              onError={() => fail("照片加载失败")}
            />
          </div>
          <button className="zoomToggle" onClick={() => setZoom(!zoom)}>
            {zoom ? "适应屏幕" : "1:1 原图"}
          </button>
          <div className="photoNav">
            {prev && (
              <button aria-label="上一张" onClick={prev}>
                <ChevronLeft />
              </button>
            )}
            {next && (
              <button aria-label="下一张" onClick={next}>
                <ChevronRight />
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          {music && <img src={cover(m)} alt="" />}
          <video
            className={"cue" + size}
            ref={video}
            playsInline
            muted={muted}
            onClick={toggle}
            onDoubleClick={full}
            onPlay={() => pause(false)}
            onPause={() => pause(true)}
            onEnded={() => {
              pos.current = m.duration;
              if (next && m.kind === "tv") {
                if (prefs.autoplay) countdown(5);
                else close();
              } else (next || close)();
            }}
            onTimeUpdate={(e) => {
              if (!e.currentTarget.readyState) return;
              pos.current = e.currentTarget.currentTime + (direct ? 0 : offset);
              if (!dragging.current) tick(pos.current);
            }}
          />
          <div className="controls">
            {chapterOpen && (
              <section className="chapterBar" aria-label="章节选择">
                <div className="chapterHead">
                  <strong>章节选择</strong>
                  <button
                    aria-label="上一页章节"
                    onClick={() => pageChapters(-1)}
                  >
                    <ChevronLeft />
                  </button>
                  <button
                    aria-label="下一页章节"
                    onClick={() => pageChapters(1)}
                  >
                    <ChevronRight />
                  </button>
                </div>
                <div className="chapterRow" ref={chapterRow}>
                  {chapters.map((chapter, i) => (
                    <button
                      key={chapter.start}
                      className="chapterCard"
                      aria-current={currentChapter === i ? "true" : undefined}
                      title={chapter.title}
                      onClick={() => seek(chapter.start)}
                    >
                      <span className="chapterStill">
                        <img
                          src={`/chapter/${m.id}/${i}`}
                          alt=""
                          loading="lazy"
                          decoding="async"
                          onError={(e) => {
                            e.currentTarget.hidden = true;
                          }}
                        />
                      </span>
                      <span>{chapter.title}</span>
                      <small>{chapterTime(chapter.start)}</small>
                    </button>
                  ))}
                </div>
              </section>
            )}
            {!music && (
              <button
                className="skip"
                aria-label="快退 10 秒"
                onClick={() => skip(-10)}
              >
                ↶10
              </button>
            )}
            <button aria-label={paused ? "播放" : "暂停"} onClick={toggle}>
              {paused ? <Play /> : <Pause />}
            </button>
            {!music && (
              <button
                className="skip"
                aria-label="快进 30 秒"
                onClick={() => skip(30)}
              >
                30↷
              </button>
            )}
            {next && (
              <button aria-label="下一个" onClick={next}>
                <SkipForward />
              </button>
            )}
            <span>{clock(time)}</span>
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
                        : bubble.left,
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
                        backgroundPosition:
                          "-" + frame.x + "px -" + frame.y + "px",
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
                onPointerLeave={() => hover(undefined)}
                onPointerMove={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const x = Math.max(
                    0,
                    Math.min(rect.width, e.clientX - rect.left),
                  );
                  hover({ left: x, time: (x / rect.width) * m.duration });
                }}
                type="range"
                value={time}
                min={0}
                max={m.duration || 1}
                onChange={(e) => tick(+e.target.value)}
                onPointerDown={(e) => {
                  dragging.current = true;
                  e.currentTarget.setPointerCapture(e.pointerId);
                }}
                onPointerCancel={() => {
                  dragging.current = false;
                }}
                onPointerUp={(e) => {
                  dragging.current = false;
                  seek(+e.currentTarget.value);
                }}
                onKeyUp={(e) => seek(+e.currentTarget.value)}
              />
            </div>
            <span>{clock(m.duration)}</span>
            <button aria-label="静音" onClick={toggleMute}>
              {muted ? <VolumeX /> : <Volume2 />}
            </button>
            <input
              className="volume"
              aria-label="音量"
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={muted ? 0 : volume}
              onChange={(e) => adjust(+e.target.value)}
            />
            {!music && (
              <>
                {chapters.length > 0 && (
                  <button
                    ref={chapterButton}
                    aria-label="章节"
                    title="章节"
                    aria-expanded={chapterOpen}
                    className={chapterOpen ? "active" : undefined}
                    onClick={() => {
                      show(false);
                      setChapterOpen(!chapterOpen);
                    }}
                  >
                    <LayoutGrid />
                  </button>
                )}
                <button
                  aria-label="播放设置"
                  onClick={() => {
                    setChapterOpen(false);
                    show(!settings);
                  }}
                >
                  <Settings2 />
                </button>
                <button aria-label="全屏" onClick={full}>
                  <Maximize />
                </button>
              </>
            )}
          </div>
        </>
      )}
      <div className="playing">
        <strong>
          {m.title} {code(m)}
        </strong>
        <button aria-label="停止播放" onClick={close}>
          <X />
        </button>
      </div>
      {settings && (
        <section className="pop">
          {mode && (
            <strong className="mode" data-mode={mode}>
              {mode === "Direct Play"
                ? "直接播放"
                : mode === "Direct Stream"
                  ? "无损直传"
                  : "实时转码"}{" "}
              {mode}
              {encoder && " · " + encoder}
            </strong>
          )}
          <label>
            播放速度
            <select
              value={speed}
              onChange={(e) => {
                update({ ...prefs, speed: +e.target.value });
                flash({ text: e.target.value + "x" });
              }}
            >
              {[0.75, 1, 1.25, 1.5, 2].map((x) => (
                <option key={x} value={x}>
                  {x}x
                </option>
              ))}
            </select>
          </label>
          <label>
            画质
            <select
              value={quality}
              onChange={(e) => {
                restart(pos.current);

                const nextQuality = e.target.value;
                setQuality(nextQuality);
                update({ ...prefs, quality: nextQuality });
                if (nextQuality === "direct") {
                  setAudio(0);
                  if (burnSub !== undefined) setSub(-1);
                }
              }}
            >
              {playerQualities(quality, canDirect(m)).map((q) => (
                <option value={q} key={q}>
                  {q === "direct"
                    ? "直接播放"
                    : q === "original"
                      ? "原画质（自动直传/转码）"
                      : q}
                </option>
              ))}
            </select>
          </label>
          {m.audio.length > 0 && (
            <label>
              音轨
              <select
                value={audio}
                onChange={(e) => {
                  restart(pos.current);

                  setAudio(+e.target.value);
                  if (direct) setQuality("original");
                }}
              >
                {m.audio.map((a, i) => (
                  <option key={i} value={i}>
                    {a.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            字幕
            <select
              value={sub}
              onChange={(e) => {
                fail("");
                const index = +e.target.value;
                if (burnSub !== undefined || m.subs[index]?.bitmap)
                  restart(pos.current);
                if (m.subs[index]?.bitmap) {
                  if (direct) setQuality("original");
                  notify("图形字幕已启用转码烧录");
                }
                setDelay(0);
                setSub(index);
                rememberSubtitle(m, index);
              }}
            >
              <option value={-1}>关闭</option>
              {m.subs.map((a, i) => (
                <option key={i} value={i}>
                  {a.label}
                </option>
              ))}
              {local && (
                <option value={m.subs.length}>本地 · {local.name}</option>
              )}
            </select>
          </label>
          <small className="activeSub">
            当前字幕 · {activeLabel || "关闭"}
          </small>
          <label className="localSub">
            加载本地字幕 (.srt / .vtt / .smi / .sami)
            <input
              type="file"
              accept=".srt,.vtt,.smi,.sami"
              onChange={(e) => {
                void loadLocal(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </label>
          {burnSub === undefined && (
            <>
              <label>
                字幕字号
                <select
                  value={size}
                  onChange={(e) =>
                    update({ ...prefs, subsize: e.target.value })
                  }
                >
                  {["小", "中", "大"].map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </label>
              {sub >= 0 && (
                <div className="subtitleSync">
                  字幕时间偏移 <output>{delay.toFixed(1)}s</output>
                  <div>
                    <button onClick={() => setDelay((d) => d - 0.5)}>
                      -0.5s
                    </button>
                    <button onClick={() => setDelay(0)}>归零</button>
                    <button onClick={() => setDelay((d) => d + 0.5)}>
                      +0.5s
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      )}
      {error && (
        <p role="alert" onClick={() => fail("")}>
          {error}
        </p>
      )}
    </div>
  );
}
