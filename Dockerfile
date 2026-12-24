# syntax=docker/dockerfile:1

FROM node:22.19-bookworm-slim AS base

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"

RUN corepack enable && corepack prepare pnpm@11.23.0 --activate

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    git \
    python3 \
    fonts-noto-cjk \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/runtime/package.json apps/runtime/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/database/package.json packages/database/package.json
COPY packages/pi-adapter/package.json packages/pi-adapter/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/tool-registry/package.json packages/tool-registry/package.json

RUN pnpm install --frozen-lockfile

FROM deps AS runner
COPY . .

RUN pnpm exec vite build && mkdir -p /app/data

ENV NODE_ENV=production
ENV DATA_DIR=/app/data
ENV SERVE_WEB=true

EXPOSE 3000 3100

CMD ["sh", "-c", "pnpm db:migrate && pnpm start"]
