ARG HARNESS_BASE=node:24-bookworm
FROM ${HARNESS_BASE}
ENV LANG=C.UTF-8
WORKDIR /benchmark-deps
COPY --from=oven/bun:1.3.0 /usr/local/bin/bun /usr/local/bin/bun
COPY package.json bun.lock ./
COPY patches ./patches
RUN bun install --frozen-lockfile --ignore-scripts
RUN node --input-type=module -e "import { chromium } from 'playwright'; const browser = await chromium.launch(); await browser.close()" \
    || bun x --no-install playwright install --with-deps --only-shell chromium
WORKDIR /workspace
