FROM node:24-bookworm AS branding
WORKDIR /app
COPY scripts/prepare-site.mjs ./scripts/
COPY rust-telegram/src/auth.rs rust-telegram/src/link.html ./rust-telegram/src/
ARG ASHBAL_SITE
RUN node scripts/prepare-site.mjs telegram

FROM rust:1.93-bookworm AS build
WORKDIR /app/rust-telegram
COPY rust-common /app/rust-common
COPY rust-agent /app/rust-agent
COPY rust-telegram/Cargo.toml rust-telegram/Cargo.lock ./
COPY rust-telegram/src ./src
COPY --from=branding /app/rust-telegram/src/ ./src/
RUN cargo build --release --locked

FROM debian:bookworm-slim
WORKDIR /app
COPY --from=build /app/rust-telegram/target/release/ashbal-telegram /usr/local/bin/ashbal-telegram
CMD ["ashbal-telegram"]
