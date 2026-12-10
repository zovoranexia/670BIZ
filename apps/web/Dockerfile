# syntax=docker/dockerfile:1.7
# 670Biz web (Next.js, standalone output). Build context = repository root:
#   docker build -f apps/web/Dockerfile -t 670biz-web .
# (docker-compose.yml does this for you.)

ARG NODE_VERSION=22
FROM node:${NODE_VERSION}-alpine AS base
RUN apk add --no-cache libc6-compat \
 && npm install -g pnpm@12.18.0
WORKDIR /repo

# ---- dependencies (cached until a manifest or the lockfile changes) -----------
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/web/package.json apps/web/package.json
COPY apps/api/package.json apps/api/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/database/package.json packages/database/package.json
# `--ignore-scripts` skips the root postinstall, which builds @670biz/shared before its sources are
# copied into the image; shared is built explicitly in the build stage below.
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --ignore-scripts --filter @670biz/web...

# ---- build ---------------------------------------------------------------------
FROM deps AS build
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/web apps/web
# Public values are inlined into the client bundle at build time.
ARG NEXT_PUBLIC_APP_URL
ARG NEXT_PUBLIC_API_URL
ARG NEXT_PUBLIC_DEFAULT_LOCALE=en
ARG NEXT_PUBLIC_DEFAULT_TIMEZONE=Asia/Dili
# Separate public-demo deployment the "Try demo" button links to (empty: demo, if any, runs here).
ARG NEXT_PUBLIC_DEMO_URL=
ENV NEXT_PUBLIC_APP_URL=$NEXT_PUBLIC_APP_URL \
    NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL \
    NEXT_PUBLIC_DEMO_URL=$NEXT_PUBLIC_DEMO_URL \
    NEXT_PUBLIC_DEFAULT_LOCALE=$NEXT_PUBLIC_DEFAULT_LOCALE \
    NEXT_PUBLIC_DEFAULT_TIMEZONE=$NEXT_PUBLIC_DEFAULT_TIMEZONE \
    NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @670biz/shared build \
 && pnpm --filter @670biz/web build

# ---- runtime -------------------------------------------------------------------
FROM node:${NODE_VERSION}-alpine AS web
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
WORKDIR /app
RUN addgroup -S app && adduser -S app -G app
# outputFileTracingRoot is the repo root, so the standalone server lives at apps/web/server.js
COPY --from=build --chown=app:app /repo/apps/web/.next/standalone ./
COPY --from=build --chown=app:app /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=app:app /repo/apps/web/public ./apps/web/public
USER app
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD wget -qO- http://127.0.0.1:3000/ >/dev/null || exit 1
CMD ["node", "apps/web/server.js"]
