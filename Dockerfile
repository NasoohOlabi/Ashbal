FROM node:24-bookworm AS frontend-toolchain
WORKDIR /app
COPY --from=oven/bun:1.4.5 /usr/local/bin/bun /usr/local/bin/bun

FROM frontend-toolchain AS build
COPY package.json bun.lock ./
COPY patches ./patches
RUN bun install --frozen-lockfile --ignore-scripts
COPY index.html vite.config.ts tsconfig*.json ./
COPY src ./src
COPY shared ./shared
COPY rust-common/student-name-rules.json ./rust-common/
COPY public ./public
COPY scripts/precompress-assets.mjs scripts/build-qr-card-pdf.mjs ./scripts/
COPY scripts/site.ts scripts/service-worker.ts ./scripts/
COPY sites ./sites
ARG ASHBAL_SITE=al-bouti
RUN bun x --no-install vite build && node scripts/precompress-assets.mjs
RUN bun scripts/build-qr-card-pdf.mjs /app

FROM rust:1.95-bookworm AS rust-build
WORKDIR /app/rust-sync
COPY rust-common/Cargo.toml /app/rust-common/Cargo.toml
COPY rust-agent/Cargo.toml /app/rust-agent/Cargo.toml
COPY rust-sync/Cargo.toml rust-sync/Cargo.lock ./
# Cache locked dependencies before copying application source.
RUN mkdir -p src /app/rust-common/src /app/rust-agent/src \
    && printf 'fn main() {}\n' > src/main.rs \
    && touch /app/rust-common/src/lib.rs /app/rust-agent/src/lib.rs \
    && cargo build --release --locked \
    && cargo clean --release --locked -p ashbal-workspace-relay -p ashbal-common -p ashbal-agent
COPY rust-common /app/rust-common
COPY rust-agent/src /app/rust-agent/src
COPY shared/verseCounts.json /app/shared/verseCounts.json
COPY shared/mushaf.json /app/shared/mushaf.json
COPY rust-sync/src ./src
COPY sites /app/sites
ARG ASHBAL_SITE=al-bouti
RUN cargo build --release --locked

FROM debian:bookworm-slim AS standalone
COPY --from=rust-build /app/rust-sync/target/release/ashbal-workspace-relay /usr/local/bin/relay
USER 65532:65532
EXPOSE 3001
CMD ["relay"]

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates chromium-headless-shell fonts-liberation \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 65532 nonroot \
    && useradd --uid 65532 --gid 65532 --no-create-home --no-log-init --shell /usr/sbin/nologin nonroot
WORKDIR /app
# Keep large response buffers independently releasable after repeated reads.
ENV MALLOC_MMAP_THRESHOLD_=131072 MALLOC_ARENA_MAX=4
ENV NODE_ENV=production ASSET_DIR=/app/dist PORT=3000 \
    ASHBAL_QR_PDF_CHROMIUM=/usr/bin/chromium-headless-shell
COPY --from=build /app/dist ./dist
COPY --from=build /app/qr-card-pdf.js ./qr-card-pdf.js
COPY --from=rust-build /app/rust-sync/target/release/ashbal-workspace-relay /usr/local/bin/ashbal-web
USER 65532:65532
CMD ["/usr/local/bin/ashbal-web"]
