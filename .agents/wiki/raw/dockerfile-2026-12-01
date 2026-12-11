# syntax=docker/dockerfile:1

# The frontend build type-checks e2e/bots.e2e.ts, which imports the TypeScript
# SDK sources, so the SDK's own node_modules must exist in the builder too.
FROM node:24-bookworm-slim AS web
WORKDIR /src
COPY frontend/package.json frontend/package-lock.json ./frontend/
COPY sdk/typescript/package.json sdk/typescript/package-lock.json ./sdk/typescript/
WORKDIR /src/frontend
RUN npm ci
WORKDIR /src/sdk/typescript
RUN npm ci
WORKDIR /src
COPY frontend ./frontend
COPY sdk/typescript ./sdk/typescript
WORKDIR /src/frontend
RUN npm run build

FROM golang:1.26.11-bookworm AS api
WORKDIR /src/backend
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend ./
ARG VERSION=dev
ARG COMMIT=none
RUN CGO_ENABLED=0 go build -trimpath -buildvcs=false \
    -ldflags="-s -w -X main.version=${VERSION} -X main.commit=${COMMIT}" \
    -o /out/fastchat .

FROM alpine:3.22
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
