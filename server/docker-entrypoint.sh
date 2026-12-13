#!/bin/sh
set -eu

SQLITE_TARGET="${SQLITE_PATH:-/data/portus.db}"
case "$SQLITE_TARGET" in
  :memory:*|file:*)
    DATA_DIR=""
    ;;
  *)
    DATA_DIR="$(dirname "$SQLITE_TARGET")"
    ;;
esac

if [ -n "$DATA_DIR" ] && [ "$DATA_DIR" != "." ]; then
  mkdir -p "$DATA_DIR"
fi

# When started as root (default Docker / Docker Compose), ensure the data directory
# (including host bind mounts or pre-existing root-owned volumes) is owned by portus (10001:10001),
# then drop privileges before starting portus-server.
if [ "$(id -u)" = "0" ]; then
  if [ -n "$DATA_DIR" ] && [ -d "$DATA_DIR" ]; then
    chown -R portus:portus "$DATA_DIR"
  fi
  exec su-exec portus:portus /usr/local/bin/portus-server "$@"
fi

# If container was explicitly launched with a custom non-root `user:`, run directly.
exec /usr/local/bin/portus-server "$@"
