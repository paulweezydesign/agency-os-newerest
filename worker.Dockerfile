# syntax=docker/dockerfile:1

# The worker image. It deploys on its own and never contains the Next.js
# control plane: only the bundle in dist/worker and the production
# dependencies the bundle loads at run time (mongoose, zod), installed from
# the committed lockfile.
#
#   npm run worker:build            # dist/worker must exist first
#   docker build -f worker.Dockerfile -t agencyos-worker .
#   docker compose --profile worker up --build
#
# Runs against the MONGODB_URI of the environment it is deployed to; it
# needs no Auth.js or integration secrets. See docs/worker.md.

FROM node:24-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

# Dependencies first, pinned by the lockfile. --ignore-scripts: no package
# install script runs during the build.
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund

# The worker bundles from the repository's TypeScript: the shared contracts
# in src/contracts, the queue in src/lib/worker-queue, and src/worker itself.
COPY tsconfig.json ./
COPY src ./src
COPY scripts/worker ./scripts/worker
RUN node scripts/worker/build.mjs

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production

# The bundle loads its packages from node_modules at run time.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
  && npm cache clean --force

COPY --from=build /app/dist ./dist

# SIGTERM stops the worker after the job in hand: CMD stays PID 1.
CMD ["node", "--enable-source-maps", "dist/worker/main.mjs"]
