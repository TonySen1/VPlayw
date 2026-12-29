import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzip } from "node:zlib";
import { promisify } from "node:util";
import { defineConfig } from "vite";

const compress = promisify(gzip);

export default defineConfig({
  // The server muxes a single audio track and serves subtitles separately.
  resolve: { alias: [{ find: /^hls[.]js$/, replacement: "hls.js/light" }] },
  plugins: [
    {
      name: "precompress-text",
      apply: "build",
      // Vite rewrites lazy import URLs after generateBundle. Compress only
      // the final bytes on disk, including the generated HTML entry.
      async writeBundle({ dir }, bundle) {
        await Promise.all(
          Object.keys(bundle)
            .filter((name) => /[.](js|css|html)$/.test(name))
            .map(async (name) => {
              const file = join(dir, name);
              const content = await readFile(file);
              await writeFile(
                file + ".gz",
                await compress(content, { level: 9 }),
              );
            }),
        );
      },
    },
  ],
});
