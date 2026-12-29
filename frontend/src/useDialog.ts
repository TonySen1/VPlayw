import { useLayoutEffect, useEffectEvent, useRef } from "react";

export function useDialog<T extends HTMLElement>(close: () => void) {
  const ref = useRef<T>(null);
  const dismiss = useEffectEvent(close);
  useLayoutEffect(() => {
    const root = ref.current!;
    const before = document.activeElement;
    const focusable = () =>
      Array.from(
        root.querySelectorAll<HTMLElement>(
          "button,input,textarea,select,summary,a[href],[tabindex]",
        ),
      ).filter(
        (x) =>
          x.tabIndex >= 0 &&
          !x.matches(":disabled") &&
          x.getClientRects().length,
      );
    focusable()[0]?.focus({ preventScroll: true });
    function key(e: KeyboardEvent) {
      if (e.isComposing) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        dismiss();
        return;
      }
      if (e.key !== "Tab") return;
      const controls = focusable(),
        first = controls[0],
        last = controls.at(-1);
      if (
        !root.contains(document.activeElement) ||
        document.activeElement === (e.shiftKey ? first : last)
      ) {
        e.preventDefault();
        (e.shiftKey ? last : first)?.focus();
      }
    }
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("keydown", key);
      if (before instanceof HTMLElement) before.focus({ preventScroll: true });
    };
  }, []);
  return ref;
}
