import { useEffect, useState } from "react";
import { api } from "./model";
export function CacheStats() {
  const [stats, set] = useState<{ count: number; bytes: number }>();
  useEffect(() => {
    api<{ count: number; bytes: number }>("previewStats")
      .then(set)
      .catch(() => {});
  }, []);
  return stats ? (
    <p>
      预览缓存 · {stats.count} 部 · {(stats.bytes / 1048576).toFixed(1)} MB
    </p>
  ) : null;
}
