import { defaults, streamQualities, type Media } from "../model.ts";

export function hevcCodec(m: Pick<Media, "videoProfile" | "pix_fmt" | "hdr">) {
  return /main\s*10/i.test(m.videoProfile ?? "") ||
    /10(?:le|be)$/.test(m.pix_fmt ?? "") ||
    m.hdr
    ? "hvc1.2.4.L153.B0"
    : "hvc1.1.6.L153.B0";
}

export function hdrDisplaySupported(
  match: (query: string) => { matches: boolean } = (query) =>
    window.matchMedia(query),
) {
  try {
    return match("(dynamic-range: high)").matches === true;
  } catch {
    return false;
  }
}

export function playerQualities(quality: string, compatible: boolean) {
  return quality === "direct" || compatible
    ? ["direct", ...streamQualities]
    : streamQualities;
}

export function initialQuality(
  m: Media,
  preferred: string,
  fallback: string,
  sub: number,
  hdrDirect = defaults.hdrDirect,
) {
  if (m.kind === "music" || m.kind === "photo") return "direct";
  if (preferred !== "auto" && preferred !== "direct") return preferred;
  if (!canDirect(m, hdrDirect)) return fallback;
  return m.subs[sub]?.bitmap ? "original" : "direct";
}

export function canDirect(
  m: Media,
  hdrDirect = defaults.hdrDirect,
  hdrDisplay = hdrDisplaySupported,
  supports = (mime: string) =>
    !!document.createElement("video").canPlayType(mime),
) {
  if (m.kind === "music" || m.kind === "photo") return true;
  if (m.hdr && !hdrDirect && !hdrDisplay()) return false;
  if (!["mp4", "m4v", "webm"].includes(m.ext)) return false;
  const mime = m.ext === "webm" ? "video/webm" : "video/mp4";
  const codecs: Record<string, string> = {
    h264: "avc1.42E01E",
    hevc: hevcCodec(m),
    h265: hevcCodec(m),
    vp8: "vp8",
    vp9: "vp9",
    av1: "av01.0.05M.08",
    aac: "mp4a.40.2",
    mp3: "mp3",
    opus: "opus",
    vorbis: "vorbis",
  };
  const tracks = [
    m.codec,
    ...m.audio.slice(0, 1).map((a) => a.codec || ""),
  ].map((c) => codecs[c]);
  return (
    tracks.every(Boolean) &&
    supports(mime + '; codecs="' + tracks.join(", ") + '"')
  );
}

export async function hevcSupported(m: Media) {
  const codec = hevcCodec(m);
  const contentType = 'video/mp4; codecs="' + codec + '"';
  try {
    if (!globalThis.MediaSource?.isTypeSupported(contentType)) return false;
    const info = await navigator.mediaCapabilities.decodingInfo({
      type: "media-source",
      video: {
        contentType,
        ...(m.hdr && {
          colorGamut: "rec2020" as const,
          transferFunction:
            m.color_transfer === "arib-std-b67"
              ? ("hlg" as const)
              : ("pq" as const),
        }),
        width: m.width || 1920,
        height: m.height || 1080,
        bitrate: m.bitrate || 9000000,
        framerate: 30,
      },
    });
    return info.supported && info.powerEfficient;
  } catch {
    return false;
  }
}
