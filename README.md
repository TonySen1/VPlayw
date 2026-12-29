<div align="center">

# VPlayw

中文 | [English](README.en.md)

轻量级单容器自托管流媒体服务器（Rust + React + FFmpeg + SQLite），致敬 Plex 影院体验，原生支持 `linux/amd64` 与 `linux/arm64`。

<p align="center">
  <a href="https://github.com/TonySen1/VPlayw/stargazers"><img src="https://img.shields.io/github/stars/TonySen1/VPlayw?style=flat&cacheSeconds=1800&label=Stars&color=f5a623&labelColor=15181e" alt="Stars"></a>
  <a href="https://github.com/TonySen1/VPlayw/network/members"><img src="https://img.shields.io/github/forks/TonySen1/VPlayw?style=flat&cacheSeconds=1800&label=Forks&color=f5a623&labelColor=15181e" alt="Forks"></a>
  <a href="https://github.com/TonySen1/VPlayw/releases"><img src="https://img.shields.io/github/v/release/TonySen1/VPlayw?style=flat&cacheSeconds=1800&label=Release&color=f5a623&labelColor=15181e" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/TonySen1/VPlayw?style=flat&cacheSeconds=1800&label=License&color=f5a623&labelColor=15181e" alt="License"></a>
  <a href="https://hub.docker.com/r/notfazess/vplayw"><img src="https://img.shields.io/docker/pulls/notfazess/vplayw?style=flat&label=Docker%20Pulls&color=f5a623&labelColor=15181e" alt="Docker Pulls"></a>
  <img src="https://img.shields.io/badge/Arch-amd64%20%7C%20arm64-f5a623?style=flat&labelColor=15181e" alt="Arch">
</p>

</div>

## 核心功能

| 模块 | 亮点 |
| --- | --- |
| **多类型媒体库** | 支持电影、剧集、音乐与照片；本地 NFO / 封面自动识别、TMDB 刮削、字段锁定与空挂载防误删 |
| **流媒体与转码** | Direct Play / 无损直传（H.264 & HEVC）/ HLS 实时转码；NVENC / QSV / VAAPI 硬件加速与 HDR 色调映射 |
| **播放与字幕** | 内嵌与外挂字幕（SRT / VTT / SMI / PGS）、章节预览栏、Trickplay 进度条缩略图、偏好持久化与自动连播 |
| **万级片库体验** | SQLite 索引分页、防抖即时搜索、去重多维筛选、虚拟滚动海报墙、合集与播放列表 |
| **家庭共享与运维** | 多用户 4 位 PIN 切换、年龄分级、实时活动监控、在线热备恢复、原生兼容 Homepage `plex` 卡片 |

<details>
<summary>展开查看完整技术细节</summary>

- **刮削与海报**：自动识别中英文命名、本地 NFO 与多种封面命名（`poster` / `folder` / `backdrop` / `fanart` / `landscape` / `metadata`），支持手动编辑资料、字段锁定、上传自定义海报/背景与视频抽帧；空挂载或异常大比例缺失时自动暂停清理。
- **字幕与操控**：支持同目录异名字幕与 `Subs/` 子目录、PGS 图形字幕烧录、播放器临时加载本地 `.srt` / `.vtt`、字号与时间偏移微调、单集/整剧字幕记忆与键盘快捷键。
- **安全与备份**：Argon2 + HttpOnly Cookie 鉴权、独立只读 Homepage Token；内置 SQLite Online Backup 不停机热备（可选打包自定义头像与海报）、JSON 配置导入导出与恢复前自动快照。

</details>

## 快速部署（Docker / GHCR & Docker Hub）

预构建镜像同时支持 `linux/amd64` 与 `linux/arm64`，可在 [GHCR 镜像页面](https://github.com/TonySen1/VPlayw/pkgs/container/vplayw) 查看已发布的容器版本：

```text
# GHCR（推荐）
ghcr.io/tonysen1/vplayw:0.1.5
ghcr.io/tonysen1/vplayw:latest

# Docker Hub
notfazess/vplayw:0.1.5
notfazess/vplayw:latest
```

需要 Docker 与 Docker Compose v2。

1. 创建独立的部署目录，下载 [docker-compose.yml（v0.1.5）](https://raw.githubusercontent.com/TonySen1/VPlayw/v0.1.5/docker-compose.yml)，保存为 `docker-compose.yml`。如果已下载完整项目源码，也可在项目根目录操作。
2. 在 Compose 文件旁创建 `.env`，固定镜像版本并填写实际存在的媒体目录：

   ```dotenv
   VPLAYW_IMAGE=ghcr.io/tonysen1/vplayw:0.1.5
   VPLAYW_MEDIA=/path/to/media
   ```

   Windows 可将媒体目录改为 `D:/Media`；如需使用 Docker Hub，将镜像改为 `notfazess/vplayw:0.1.5`。
3. 在该目录中运行（直接使用预构建镜像，无需下载源码或本地构建）：

   ```sh
   docker compose up -d --no-build
   ```

默认仅在 Docker 宿主机上监听 `http://127.0.0.1:8096`，首次访问创建管理员账户，并在侧栏「媒体库 +」添加 `/media` 下的子目录。

若宿主机的 `8096` 已被 Jellyfin 等服务占用，可在 `.env` 中添加 `VPLAYW_PORT=18096`（确保该端口空闲），再运行上述启动命令，并访问 `http://127.0.0.1:18096`。无需停止现有服务。

常用环境变量：

- `VPLAYW_IMAGE`：使用的容器镜像（默认 `ghcr.io/tonysen1/vplayw:latest`；推荐固定版本）
- `VPLAYW_MEDIA`：宿主机媒体根目录（以只读方式挂载至容器 `/media`）
- `VPLAYW_PORT`：宿主机映射端口（默认 `8096`）
- `VPLAYW_BIND`：绑定地址（默认 `127.0.0.1`，局域网访问可设为局域网 IP，公网建议配合 HTTPS 反代）

停止服务（保留数据库与配置卷，**不要加 `-v`**）：

```sh
docker compose down
```

### 推荐目录结构

```text
/media/Movies/电影名 (2024)/电影名.2024.mkv
/media/TV/剧集名 (2024)/Season 01/S01E01.mkv
/media/Music/专辑名/01 - 曲目.flac
/media/Photos/相册/photo.jpg
```

## 硬件加速

可在整页设置「设置 → 转码器」选择 `NVENC`、`VAAPI` 或 `QSV`，并配合 [docker-compose.hwaccel.yml](docker-compose.hwaccel.yml) 透传设备：

```sh
# Linux Intel / AMD (VAAPI / QSV)
HWACCEL=vaapi docker compose -f docker-compose.yml -f docker-compose.hwaccel.yml up -d --build
```

NVIDIA 主机启用 `docker-compose.hwaccel.yml` 中的 GPU 透传配置（镜像已内置 `NVIDIA_DRIVER_CAPABILITIES=compute,video,utility`）。

从源码构建时默认使用 `full`。可通过 `docker build --build-arg HWACCEL_VARIANT=standard -t vplayw:standard .` 构建精简版。`standard` 和 `nvidia` 都省去 VAAPI 驱动，NVIDIA 宿主机需通过 NVIDIA Container Toolkit 注入驱动。`intel` 和 `full` 包含 Mesa，amd64 还包含 Intel 驱动。用 Compose 构建 NVIDIA 版本时可运行

```sh
HWACCEL_VARIANT=nvidia VPLAYW_IMAGE=vplayw:nvidia docker compose -f docker-compose.yml -f docker-compose.hwaccel.yml build vplayw
```

为兼容已有 NAS 卷，默认沿用原运行用户。若要用非 root 用户，可在 Compose 覆盖文件中设置 `user: "1000:1000"`，按宿主机实际 UID/GID 调整。请先确认该用户能读写 `/config`、`/transcode` 及已有文件，能读取媒体，并具备所需 GPU 设备权限。

## 备份与恢复

在右上角扳手进入整页设置 **「管理 → 备份与恢复」**：

- **在线热备**：基于 SQLite Online Backup API 一键生成一致性数据库备份并下载。
- **配置包**：导出设置、媒体库路径、片单与观看进度（JSON），支持合并或覆盖导入。
- **安全回滚**：上传恢复前自动执行数据库完整性校验，并在 `/config/backups/` 保存恢复前安全快照。

## Homepage 仪表盘集成

VPlayw 内置兼容 [Homepage](https://gethomepage.dev/widgets/services/plex/) 官方 `plex` 卡片的只读 XML 接口。在 **「设置 → 服务器常规 → Homepage / Plex 兼容接口」** 生成只读 Token 并开启开关后，直接加入 `services.yaml` 即可展示活动流、电影、剧集与专辑统计：

```yaml
- VPlayw:
    href: http://your-host:8096
    widget:
      type: plex
      url: http://your-host:8096
      key: <只读 Token>
      fields: ["streams", "movies", "tv", "albums"]
```

## 开源协议

本项目基于 **[MIT License](LICENSE)** 开源，详见 [LICENSE](LICENSE)。
