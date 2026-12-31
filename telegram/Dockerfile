FROM rust:1.93-bookworm AS build
WORKDIR /app/rust-telegram
COPY rust-common /app/rust-common
COPY rust-agent /app/rust-agent
COPY rust-telegram/Cargo.toml rust-telegram/Cargo.lock ./
COPY rust-telegram/src ./src
COPY sites /app/sites
ARG ASHBAL_SITE=al-bouti
RUN cargo build --release --locked

FROM debian:bookworm-slim
WORKDIR /app
COPY --from=build /app/rust-telegram/target/release/ashbal-telegram /usr/local/bin/ashbal-telegram
CMD ["ashbal-telegram"]
