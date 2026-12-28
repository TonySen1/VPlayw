<div align="center">

# VPlayw

[中文](README.md) | English

Lightweight single-container self-hosted media server (Rust + React + FFmpeg + SQLite), inspired by Plex, with native `linux/amd64` and `linux/arm64` support.

<p align="center">
  <a href="https://github.com/TonySen1/VPlayw/stargazers"><img src="https://img.shields.io/github/stars/TonySen1/VPlayw?style=flat&cacheSeconds=1800&label=Stars&color=f5a623&labelColor=15181e" alt="Stars"></a>
  <a href="https://github.com/TonySen1/VPlayw/network/members"><img src="https://img.shields.io/github/forks/TonySen1/VPlayw?style=flat&cacheSeconds=1800&label=Forks&color=f5a623&labelColor=15181e" alt="Forks"></a>
  <a href="https://github.com/TonySen1/VPlayw/releases"><img src="https://img.shields.io/github/v/release/TonySen1/VPlayw?style=flat&cacheSeconds=1800&label=Release&color=f5a623&labelColor=15181e" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/TonySen1/VPlayw?style=flat&cacheSeconds=1800&label=License&color=f5a623&labelColor=15181e" alt="License"></a>
  <a href="https://hub.docker.com/r/notfazess/vplayw"><img src="https://img.shields.io/docker/pulls/notfazess/vplayw?style=flat&label=Docker%20Pulls&color=f5a623&labelColor=15181e" alt="Docker Pulls"></a>
  <img src="https://img.shields.io/badge/Arch-amd64%20%7C%20arm64-f5a623?style=flat&labelColor=15181e" alt="Arch">
</p>

</div>

## Key Features

- **Multi-Type Media Libraries**: Supports Movies, TV Shows, Music, and Photos. Automatically parses filenames, local `.nfo` metadata, and local artwork (`poster`, `folder`, `backdrop`, `fanart`, `landscape`, and `metadata` thumbnails), with optional TMDB v3 scraping, field locking, custom poster/backdrop uploads, and video frame extraction.
- **High-Performance Streaming Engine**: Supports HTTP Range **Direct Play**, lossless video **Direct Stream** (remuxing H.264 video with audio transcoding), and Event **HLS** real-time transcoding, with NVIDIA NVENC, Intel QSV, and VAAPI hardware acceleration plus automatic software fallback.
- **Complete Subtitle & Playback Experience**: Supports embedded text subtitles, external subtitles in the movie folder or `Subs/` subdirectory, PGS bitmap subtitle burn-in, temporary local `.srt`/`.vtt` loading in the player, font size & timing offset adjustment, preferred language auto-selection, seek-bar video preview thumbnails (Trickplay), playback speed, persistent volume, and next-episode autoplay.
- **Built for Large Libraries**: Server-side pagination, filtering, and aggregation backed by SQLite indexes, debounced instant search dropdown, and a virtual-scrolling poster grid; includes resolution/year filters, multi-select bulk actions, collections & playlists, resume tracking, and URL hash routing.
- **Family Sharing & Management**: Argon2 + HttpOnly Cookie authentication, multi-user 4-digit PIN switching, parental age ratings, custom user avatars, and a live activity dashboard with session termination.
- **Online Backup & Restore**: Built-in SQLite Online Backup (optionally bundling custom avatars and artwork), lightweight JSON config export with merge/overwrite import, integrity verification, and automatic pre-restore safety snapshots.

## Quick Start (Docker / GHCR & Docker Hub)

Prebuilt multi-arch images support both `linux/amd64` and `linux/arm64`. See the [GHCR package](https://github.com/TonySen1/VPlayw/pkgs/container/vplayw) for published container versions:

```text
# GHCR (Recommended)
ghcr.io/tonysen1/vplayw:0.1.4
ghcr.io/tonysen1/vplayw:latest

# Docker Hub
notfazess/vplayw:0.1.4
notfazess/vplayw:latest
```

Requires Docker and Docker Compose v2.

1. Create a dedicated deployment directory and download [docker-compose.yml (v0.1.2)](https://raw.githubusercontent.com/TonySen1/VPlayw/v0.1.2/docker-compose.yml), saving it as `docker-compose.yml`. If you have already downloaded the full source tree, you can instead use the repository root.
2. Create a `.env` file next to the Compose file to pin the image version and set an existing media directory:

   ```dotenv
   VPLAYW_IMAGE=ghcr.io/tonysen1/vplayw:0.1.2
   VPLAYW_MEDIA=/path/to/media
   ```

   On Windows, use a path such as `D:/Media`. To use Docker Hub, set the image to `notfazess/vplayw:0.1.2`.
3. Run the following command in that directory (uses the prebuilt image, so a source checkout or local build is not needed):

   ```sh
   docker compose up -d --no-build
   ```

By default, VPlayw listens only on the Docker host at `http://127.0.0.1:8096`. Create the initial admin account on first visit, then add directories under `/media` via the sidebar **Libraries +** button.

If Jellyfin or another service already uses port `8096`, add `VPLAYW_PORT=18096` to `.env` (choose an available port), run the startup command above, then visit `http://127.0.0.1:18096`. There is no need to stop the existing service.

Common environment variables:

- `VPLAYW_IMAGE`: Container image (defaults to `ghcr.io/tonysen1/vplayw:latest`; pinning a version is recommended)
- `VPLAYW_MEDIA`: Host media root directory (mounted read-only at `/media`)
- `VPLAYW_PORT`: Host port mapping (default `8096`)
- `VPLAYW_BIND`: Bind address (default `127.0.0.1`; set to your LAN IP for local network access, and place behind an HTTPS reverse proxy for public exposure)

Stop the service while preserving database and config volumes (**do not pass `-v`**):

```sh
docker compose down
```

### Recommended Directory Layout

```text
/media/Movies/Movie Title (2024)/Movie.Title.2024.mkv
/media/TV/Show Name (2024)/Season 01/S01E01.mkv
/media/Music/Album Name/01 - Track Title.flac
/media/Photos/Trip/photo.jpg
```

## Hardware Acceleration

Select `NVENC`, `VAAPI`, or `QSV` under **Settings → Transcoder** and pair with [docker-compose.hwaccel.yml](docker-compose.hwaccel.yml):

```sh
# Linux Intel / AMD (VAAPI / QSV)
HWACCEL=vaapi docker compose -f docker-compose.yml -f docker-compose.hwaccel.yml up -d
```

For NVIDIA GPUs, enable the GPU passthrough block in `docker-compose.hwaccel.yml` (`NVIDIA_DRIVER_CAPABILITIES=compute,video,utility` is preconfigured in the image).

## Backup & Restore

Open the top-right wrench icon and navigate to **Manage → Backup & Restore**:

- **Online Backup**: Create and download consistent SQLite snapshots via the Online Backup API without stopping the server.
- **Config Bundle**: Export settings, library paths, collections/playlists, and watch progress as JSON, with merge or overwrite import.
- **Safe Rollback**: Uploaded backups are integrity-checked before restore, and an automatic safety snapshot is saved to `/config/backups/` beforehand.

## License

Released under the **[MIT License](LICENSE)**. See [LICENSE](LICENSE) for details.
