FROM node:24-bookworm AS frontend-toolchain
WORKDIR /app
COPY --from=oven/bun:1.3.0 /usr/local/bin/bun /usr/local/bin/bun

FROM frontend-toolchain AS build
COPY package.json bun.lock ./
COPY patches ./patches
RUN bun install --frozen-lockfile --ignore-scripts
COPY index.html vite.config.ts tsconfig*.json ./
COPY src ./src
COPY shared ./shared
COPY public ./public
COPY scripts/precompress-assets.mjs scripts/build-qr-card-pdf.mjs ./scripts/
RUN bun x --no-install vite build && node scripts/precompress-assets.mjs
RUN bun scripts/build-qr-card-pdf.mjs /app

FROM rust:1.93-bookworm AS rust-build
WORKDIR /app/rust-sync
COPY rust-common /app/rust-common
COPY rust-sync/Cargo.toml rust-sync/Cargo.lock ./
COPY rust-sync/src ./src
# Docker can restore older source timestamps than the shared Cargo target.
RUN --mount=type=cache,id=ashbal-web-cargo-registry,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,id=ashbal-web-cargo-target,target=/app/rust-sync/target,sharing=locked \
    cargo clean --release --locked -p ashbal-workspace-relay -p ashbal-common && \
    cargo build --release --locked && install -D target/release/ashbal-workspace-relay /out/ashbal-web

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates chromium-headless-shell fonts-liberation \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 65532 nonroot \
    && useradd --uid 65532 --gid 65532 --no-create-home --no-log-init --shell /usr/sbin/nologin nonroot
WORKDIR /app
ENV NODE_ENV=production ASSET_DIR=/app/dist PORT=3000 \
    ASHBAL_QR_PDF_CHROMIUM=/usr/bin/chromium-headless-shell
COPY --from=build /app/dist ./dist
COPY --from=build /app/qr-card-pdf.js ./qr-card-pdf.js
COPY --from=rust-build /out/ashbal-web /usr/local/bin/ashbal-web
USER 65532:65532
CMD ["/usr/local/bin/ashbal-web"]
