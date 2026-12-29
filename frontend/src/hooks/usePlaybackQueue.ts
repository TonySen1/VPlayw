import { useRef, useState } from "react";
import { api, episodes, type Media } from "../model";

type QueueOptions = {
  current: number;
  items: Media[];
  visible: Media[];
  matchingIds?: () => Promise<{ ids: number[] }>;
  fail: (message: string) => void;
  onStart: () => void;
};
export function usePlaybackQueue({
  current,
  items,
  visible,
  matchingIds,
  fail,
  onStart,
}: QueueOptions) {
  const [queue, play] = useState<Media[]>([]),
    [index, jump] = useState(0);
  const playRequest = useRef(0);
  function start(x: Media, set?: Media[]) {
    const request = ++playRequest.current;
    if (!set && x.kind === "tv" && !current) {
      void api<{ items: Media[] }>("item", { id: x.id })
        .then((r) => {
          if (request !== playRequest.current) return;
          const q = episodes(r.items, x);
          start(q.find((y) => y.id === x.id) || x, q);
        })
        .catch((e) => {
          if (request === playRequest.current) fail(e.message);
        });
      return;
    }
    const q =
      set ||
      (x.kind === "tv"
        ? episodes(items, x)
        : x.kind === "movie"
          ? [x]
          : visible.filter((y) => y.kind === x.kind));
    play(q);
    jump(Math.max(0, q.indexOf(x)));
    onStart();
  }
  async function playAll(random = false) {
    const request = ++playRequest.current;
    let q = [...visible];
    if (matchingIds) {
      try {
        const { ids } = await matchingIds();
        q = (await api<{ items: Media[] }>("selected", { ids })).items;
      } catch (e) {
        if (request === playRequest.current) fail((e as Error).message);
        return;
      }
    }

    if (random)
      for (let i = q.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [q[i], q[j]] = [q[j], q[i]];
      }
    if (request === playRequest.current && q.length) start(q[0], q);
  }
  const playing = queue[index];

  function stop() {
    playRequest.current++;
    play([]);
  }
  return { queue, playing, index, jump, start, playAll, stop };
}
