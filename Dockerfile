FROM --platform=$BUILDPLATFORM rust:1-bookworm AS toolchain
ARG BUILDARCH
RUN sed -i 's|http://deb|https://deb|g' /etc/apt/sources.list.d/debian.sources && apt-get update && \
    if [ "$BUILDARCH" = amd64 ]; then apt-get install -y gcc-aarch64-linux-gnu; else apt-get install -y gcc-x86-64-linux-gnu; fi && rustup target add aarch64-unknown-linux-gnu x86_64-unknown-linux-gnu
ENV CC_aarch64_unknown_linux_gnu=aarch64-linux-gnu-gcc CC_x86_64_unknown_linux_gnu=x86_64-linux-gnu-gcc CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER=aarch64-linux-gnu-gcc CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER=x86_64-linux-gnu-gcc
WORKDIR /build
COPY backend/Cargo.* ./
RUN mkdir src && echo 'fn main(){}' >src/main.rs && cargo fetch --locked
FROM toolchain AS deps
ARG TARGETARCH
RUN case "$TARGETARCH" in arm64) echo aarch64;; amd64) echo x86_64;; *) exit 1;; esac >/arch && cargo build -j3 --locked --release --target $(cat /arch)-unknown-linux-gnu
FROM deps AS server
COPY backend/src src
RUN touch src/main.rs && triple=$(cat /arch)-unknown-linux-gnu && cargo build -j3 --locked --release --target $triple && cp target/$triple/release/vplayw /vplayw

FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS web
WORKDIR /web
COPY frontend/package*.json ./
RUN npm ci --no-fund --no-audit
COPY frontend/ .
RUN npm run build

FROM debian:bookworm-slim AS tools
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg curl ca-certificates tini mesa-va-drivers \
    $(if [ "$(dpkg --print-architecture)" = amd64 ]; then echo intel-media-va-driver i965-va-driver; fi) \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
FROM tools AS runtime
ENV NVIDIA_DRIVER_CAPABILITIES=compute,video,utility
COPY --from=server /vplayw .
COPY --from=web /web/dist dist
EXPOSE 8096
HEALTHCHECK --interval=30s --timeout=5s CMD curl -fsS http://localhost:8096/api/health || exit 1
ENTRYPOINT ["/usr/bin/tini","-g","--","/app/vplayw"]
