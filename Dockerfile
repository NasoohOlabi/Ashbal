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
COPY rust-common/student-name-rules.json ./rust-common/
COPY public ./public
COPY scripts/precompress-assets.mjs ./scripts/precompress-assets.mjs
RUN bun x --no-install vite build && node scripts/precompress-assets.mjs

FROM rust:1.93-bookworm AS rust-build
WORKDIR /app/rust-sync
COPY rust-common /app/rust-common
COPY rust-sync/Cargo.toml rust-sync/Cargo.lock ./
COPY rust-sync/src ./src
RUN cargo build --release --locked

FROM busybox:1.37.0-musl@sha256:f6a95d611e0a8780fabdb2aec43e31275b2720dfefa3e41b16835bfc42454478 AS runtime-tools
# The performance lab samples cgroups from inside the running container.
RUN mkdir /runtime-bin && cp /bin/busybox /runtime-bin/ \
    && for tool in sh cat grep awk; do ln -s busybox "/runtime-bin/$tool"; done

FROM gcr.io/distroless/cc-debian12:nonroot@sha256:9dac0a79194e45a7da0158a9c6da57b217585af0786db3845d1f0ec1a0dd182f
WORKDIR /app
ENV NODE_ENV=production ASSET_DIR=/app/dist PORT=3000
COPY --from=runtime-tools /runtime-bin/ /bin/
COPY --from=build /app/dist ./dist
COPY --from=rust-build /app/rust-sync/target/release/ashbal-workspace-relay /usr/local/bin/ashbal-web
USER 65532:65532
CMD ["/usr/local/bin/ashbal-web"]
