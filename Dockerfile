# Notivelo: one image running the API, collab server, web app and reminder worker.
# Contract: docs/DEPLOY_CONTRACT.md

ARG NODE_VERSION=22
# Registry prefix for the base images ("" = Docker Hub, as before). CI passes public.ecr.aws/docker/library/ to avoid Docker Hub's anonymous pull limit.
ARG NODE_REGISTRY=

# ---- base: build toolchain -----------------------------------------------------
# better-sqlite3 compiles from source (node-gyp). The full node image already
# ships python3/make/g++ and the same Debian/glibc as the slim runtime below,
# so the compiled module is ABI-compatible and no apt step is needed.
FROM ${NODE_REGISTRY}node:${NODE_VERSION}-bookworm AS base
WORKDIR /app
COPY package.json package-lock.json ./
# Private suite packages (docs/combined-app/suite-packages.md): file:vendor/suite/*.tgz dependencies. Tarballs already in
# the build context (CI fetches them on the runner) are only checked against the lockfile; missing ones are downloaded
# with the token from a BuildKit secret, which is mounted for this one step and never written to a layer:
#   docker build --secret id=suite_packages_token,env=SUITE_PACKAGES_TOKEN .
# A no-op while package.json has no such dependency.
COPY vendor/suite ./vendor/suite
COPY scripts/fetch-suite-packages.mjs ./scripts/fetch-suite-packages.mjs
RUN --mount=type=secret,id=suite_packages_token,required=false node scripts/fetch-suite-packages.mjs

# ---- build: full install, build the web app into dist/ -----------------------
FROM base AS build
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY . .
RUN npm run build

# ---- prod-deps: production dependencies only ---------------------------------
FROM base AS prod-deps
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --no-audit --no-fund \
 && cd node_modules/better-sqlite3 \
 && rm -rf deps src build/Release/obj build/Release/obj.target build/Release/.deps build/Release/test_extension.node \
 && cd /app && node -e "new (require('better-sqlite3'))(':memory:').prepare('select 1').get()"

# ---- runtime -----------------------------------------------------------------
FROM ${NODE_REGISTRY}node:${NODE_VERSION}-bookworm-slim AS runtime
ARG GIT_SHA=unknown
ENV NODE_ENV=production \
    PORT=3001 \
    DATA_DIR=/data \
    GIT_SHA=${GIT_SHA}
LABEL org.opencontainers.image.source="https://github.com/devswartz/NoteApp" \
      org.opencontainers.image.revision="${GIT_SHA}"

WORKDIR /app
COPY --from=prod-deps --chown=1000:1000 /app/node_modules ./node_modules
COPY --from=build --chown=1000:1000 /app/dist ./dist
COPY --chown=1000:1000 package.json tsconfig.json ./
COPY --chown=1000:1000 server ./server
COPY --chown=1000:1000 shared ./shared
# The legal texts: the server puts them into the HTML of /privacy, /terms and /support (server/legalPages.ts).
COPY --chown=1000:1000 legal ./legal
# The Postgres cutover tool (docs/design/postgres-cutover-runbook.md): node scripts/pg-cutover/cutover.mjs <command>
COPY --chown=1000:1000 scripts/pg-cutover ./scripts/pg-cutover
# The identity-core cutover tools (docs/design/core-org-authority.md runbook, docs/design/core-org-import.md):
#   node --import tsx scripts/core-import/cli.ts <export|summary|import|load-mapping|diff|restore-mapping> …
#   node scripts/core-key-gen.mjs <key path> [--print-public]   (the notivelo-core private_key_jwt key)
COPY --chown=1000:1000 scripts/core-import ./scripts/core-import
COPY --chown=1000:1000 scripts/core-key-gen.mjs ./scripts/core-key-gen.mjs
# Legacy uploads → object store (docs/design/file-storage.md): node --import tsx scripts/storage-migrate.ts [--dry-run]
COPY --chown=1000:1000 scripts/storage-migrate.ts ./scripts/storage-migrate.ts

# The base image's `node` user is UID/GID 1000.
RUN mkdir -p /data/files && chown -R 1000:1000 /data
USER 1000:1000
VOLUME /data
EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3001)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

# Run node directly (not via npm) so SIGTERM reaches the app.
CMD ["node", "--import", "tsx", "server/index.ts"]
