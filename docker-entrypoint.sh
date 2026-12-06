#!/bin/sh
set -eu

# The public host bind-mounts /data from a root-owned directory. Start as root
# only long enough to make the mounted directory writable for the unprivileged
# app user, then drop privileges. If the host already runs the container as a
# non-root UID, simply exec the app.
DATA_DIR="${DATA_DIR:-/data}"
umask 027

if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR"
  chown -R node:node "$DATA_DIR"
  export HOME=/home/node
  exec gosu node "$@"
fi

exec "$@"
