import { useEffect, useState } from "react";

export function Loading({ overlay = false }: { overlay?: boolean }) {
  const [visible, show] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => show(true), 160);
    return () => clearTimeout(timer);
  }, []);
  return visible ? (
    <div className={overlay ? "toast" : undefined} role="status">
      正在加载…
    </div>
  ) : null;
}
