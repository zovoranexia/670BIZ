# syntax=docker/dockerfile:1.7
# 670Biz API + worker. Build context = repository root:
#   docker build -f apps/api/Dockerfile --target api    -t 670biz-api .
#   docker build -f apps/api/Dockerfile --target worker -t 670biz-worker .
#   docker build -f apps/api/Dockerfile --target migrate -t 670biz-migrate .
# (docker-compose.yml does this for you.)

ARG NODE_VERSION=22
FROM node:${NODE_VERSION}-alpine AS base
# openssl: required by the Prisma query engine on Alpine
RUN apk add --no-cache libc6-compat openssl \
 && npm install -g pnpm@12.18.0
WORKDIR /repo

# ---- dependencies (cached until a manifest or the lockfile changes) -----------
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/database/package.json packages/database/package.json
# `--ignore-scripts` skips the root postinstall (shared is built explicitly below);
# Prisma's own postinstall is re-run by `prisma generate`.
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --ignore-scripts --filter @670biz/api... --filter @670biz/database...

# ---- build ---------------------------------------------------------------------
FROM deps AS build
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY packages/database packages/database
COPY apps/api apps/api
RUN pnpm --filter @670biz/shared build \
 && pnpm --filter @670biz/database exec prisma generate \
 && pnpm --filter @670biz/api build

# ---- migrate: one-shot job that applies migrations (incl. ledger guards) --------
FROM build AS migrate
ENV NODE_ENV=production
WORKDIR /repo/packages/database
CMD ["pnpm", "exec", "prisma", "migrate", "deploy"]

# ---- runtime base: compiled output + production node_modules --------------------
FROM build AS runtime
ENV NODE_ENV=production
RUN addgroup -S app && adduser -S app -G app \
 && mkdir -p /app/storage && chown -R app:app /app /repo
WORKDIR /repo/apps/api
USER app
EXPOSE 4000

FROM runtime AS api
ENV PORT=4000
CMD ["node", "dist/main.js"]

# Same image, different command; scale independently of the API.
FROM runtime AS worker
CMD ["node", "dist/worker.js"]
