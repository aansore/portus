# syntax=docker/dockerfile:1

FROM --platform=$BUILDPLATFORM node:22-alpine AS web-builder

WORKDIR /web

COPY client/package.json client/package-lock.json ./
RUN npm ci

COPY client/index.html client/postcss.config.js client/tailwind.config.js client/tsconfig.json client/tsconfig.node.json client/vite.config.ts ./
COPY client/public ./public
COPY client/src ./src
RUN npm run build

FROM --platform=$BUILDPLATFORM golang:1.24-alpine AS go-builder

ARG TARGETOS
ARG TARGETARCH

WORKDIR /src

COPY server/go.mod server/go.sum ./
RUN go mod download

COPY server/ .
RUN CGO_ENABLED=0 GOOS=${TARGETOS:-linux} GOARCH=${TARGETARCH:-amd64} go build -trimpath -ldflags="-s -w" -o /out/portus-server ./cmd/server

FROM alpine:3.21

RUN apk add --no-cache ca-certificates tzdata su-exec \
    && addgroup -S -g 10001 portus \
    && adduser -S -u 10001 -G portus portus \
    && mkdir -p /data /srv/web \
    && chown -R portus:portus /data

COPY --from=go-builder /out/portus-server /usr/local/bin/portus-server
COPY --from=web-builder /web/dist /srv/web
COPY server/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

ENV PORT=8080 \
    PORTUS_IN_DOCKER=true \
    WEB_DIST_DIR=/srv/web \
    DB_DRIVER=sqlite \
    SQLITE_PATH=/data/portus.db \
    ALLOW_PUBLIC_REGISTRATION=false \
    ADMIN_EMAIL=admin@portus.local

VOLUME ["/data"]
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD wget -qO- "http://127.0.0.1:8080/health" >/dev/null 2>&1 || exit 1

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
