# syntax=docker/dockerfile:1
# Build:   podman build -t c3-findings .
# Test:    podman build --target test .
# Run:     podman run --rm -p 3000:3000 c3-findings

ARG NODE_IMAGE=docker.io/library/node:24-alpine

# ---- dependencies (production only) ----
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

# ---- test: full install + test suite, only built with --target test ----
FROM ${NODE_IMAGE} AS test
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npm test

# ---- runtime ----
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DATA_PATH=/app/data/findings.json
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY public ./public
COPY data ./data

# The image's unprivileged "node" user; the app only reads files.
USER node
EXPOSE 3000

# Honoured with --format docker; compose.yaml declares the same check.
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:3000/healthz || exit 1

# node as PID 1 handles SIGTERM itself (see src/server.js).
CMD ["node", "src/server.js"]
