# syntax=docker/dockerfile:1

# The frontend build type-checks e2e/bots.e2e.ts, which imports the TypeScript
# SDK sources, so the SDK's own node_modules must exist in the builder too.
FROM node:24-bookworm-slim AS web
WORKDIR /src
COPY package.json package-lock.json ./
COPY frontend/package.json ./frontend/
COPY packages/shared/package.json ./packages/shared/
COPY sdk/typescript/package.json sdk/typescript/package-lock.json ./sdk/typescript/
RUN npm ci
WORKDIR /src/sdk/typescript
RUN npm ci
WORKDIR /src
COPY packages/shared ./packages/shared
COPY frontend ./frontend
COPY sdk/typescript ./sdk/typescript
# Baked client identity for the "new version" banner and the version footer:
# frontend/VERSION ships with the context; the commit comes from CI via
# --build-arg (dev fallback keeps local builds working without it).
ARG VITE_APP_COMMIT=dev
WORKDIR /src/frontend
RUN npm run build

FROM golang:1.27.5-bookworm AS api
WORKDIR /src/backend
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend ./
# The api stage has no /src/frontend (stages do not share filesystems), so
# the frontend counter is copied in explicitly for the ldflags below.
COPY frontend/VERSION ./web-client-version
ARG VERSION=dev
ARG COMMIT=none
# buildNumber/webClientVersion are monotonic counters maintained by the
# pre-commit hook (backend/VERSION, frontend/VERSION); read them from the
# build context so any image — CI or local — stamps what it was built from.
RUN test -s VERSION && test -s web-client-version \
 && CGO_ENABLED=0 go build -trimpath -buildvcs=false \
    -ldflags="-s -w -X main.version=${VERSION} -X main.commit=${COMMIT} -X main.buildNumber=$(cat VERSION) -X main.webClientVersion=$(cat web-client-version)" \
    -o /out/fastchat .

FROM alpine:3.25
# Pinning Alpine package versions breaks the build on every repository update;
# the base image digest is what we pin instead.
# hadolint ignore=DL3018
RUN apk add --no-cache ca-certificates tzdata wget \
 && adduser -D -u 1000 -h /app fastchat \
 && mkdir -p /data \
 && chown -R fastchat:fastchat /app /data
WORKDIR /app
COPY --from=api /out/fastchat /usr/local/bin/fastchat
COPY --from=web /src/frontend/dist /app/dist
COPY config/docker.yaml /etc/fastchat/config.yaml
USER fastchat
EXPOSE 8080
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
ENTRYPOINT ["fastchat", "--config=/etc/fastchat/config.yaml"]
