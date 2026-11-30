# syntax=docker/dockerfile:1.7
# One image for the API, the worker and the migrations (same code, different command); a Caddy image for the web app.
# Base images are pinned to exact versions (CLAUDE.md §11). The app runs as the non-root « node » user.
ARG NODE_IMAGE=node:22.12.0-bookworm-slim

FROM ${NODE_IMAGE} AS deps
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable && corepack prepare pnpm@12.23.0 --activate
WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/db/package.json packages/db/
COPY packages/connectors/package.json packages/connectors/
RUN pnpm install --frozen-lockfile

FROM deps AS build
COPY . .
# The web app talks to the API on the same origin (/api), so no API URL is baked in.
RUN pnpm --filter @pg/web build

FROM ${NODE_IMAGE} AS app
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /app /app
USER node
# Started directly with the workspace's pinned tsx (no package manager, nothing downloaded at start-up).
# Default command: the API. The worker and the migrations override it in docker-compose.yml.
WORKDIR /app/apps/api
CMD ["./node_modules/.bin/tsx", "src/server.ts"]

FROM caddy:2.8.4-alpine AS web
COPY --from=build /app/apps/web/dist /srv/web
COPY infra/Caddyfile /etc/caddy/Caddyfile
