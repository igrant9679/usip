# How Velocity is built and started (2026-12-14).
#
# Railway builds a Dockerfile it finds at the root. Until this file the recipe was railway.toml; Railway stops reading
# that file on 1 January 2027 (docs.railway.com/config-as-code), and without it a deploy would start new code and never
# run `drizzle-kit migrate`. server/deployRecipe.test.ts fails CI if a step that must not be lost goes missing.
#
# Not in here, because a Dockerfile can't hold them: the health check (/api/health) and the restart policy. They are on
# the service's Settings page on Railway, where Build Command and Start Command must stay EMPTY: a start command there
# replaces the CMD below, and runs without a shell, so `a && b` would hand "&&" to the first program.

# Keep the major equal to .node-version and to NODE_VERSION in .github/workflows/ci.yml.
FROM node:22-bookworm-slim

WORKDIR /app

# pnpm at the version package.json pins ("packageManager", checked against its hash).
ENV COREPACK_HOME=/opt/corepack COREPACK_ENABLE_DOWNLOAD_PROMPT=0
COPY package.json pnpm-lock.yaml ./
COPY patches ./patches
RUN corepack enable && corepack install

# Dev packages are needed, at start too: drizzle-kit runs the migrations. So NODE_ENV is set only after the build.
RUN pnpm install --frozen-lockfile

COPY . .

# Railway passes a service variable to a BUILD only when it is named here. These two are the only ones the pages are
# built with (client/index.html); unset, the analytics script stays off. At run time the app gets every variable.
ARG VITE_ANALYTICS_ENDPOINT
ARG VITE_ANALYTICS_WEBSITE_ID
RUN pnpm build

ENV NODE_ENV=production
# Migrations, then the server (package.json "start:production").
CMD ["npm", "run", "start:production"]
