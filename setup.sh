#!/bin/sh
# BAGS Portable AI - one-time setup (Linux/macOS). Run as:  sh setup.sh
# Downloads Node.js, Claude Code and Codex for all supported computers onto this USB.
set -eu
NODE_VERSION=24.22.2

SOURCE=$0
while [ -h "$SOURCE" ]; do
  DIR=$(CDPATH= cd -P -- "$(dirname -- "$SOURCE")" && pwd)
  SOURCE=$(readlink -- "$SOURCE")
  case $SOURCE in /*) ;; *) SOURCE=$DIR/$SOURCE ;; esac
done
BAGS_ROOT=$(CDPATH= cd -P -- "$(dirname -- "$SOURCE")" && pwd)
export BAGS_ROOT

case $(uname -s) in
  Linux) OS=linux; CACHE=${BAGS_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/bags-portable} ;;
  Darwin) OS=darwin; CACHE=${BAGS_CACHE:-$HOME/Library/Caches/bags-portable} ;;
  *) echo "Unsupported OS: $(uname -s)" >&2; exit 1 ;;
esac
case $(uname -m) in
  x86_64|amd64) ARCH=x64 ;;
  aarch64|arm64) ARCH=arm64 ;;
  *) echo "Unsupported CPU: $(uname -m)" >&2; exit 1 ;;
esac
export BAGS_CACHE="$CACHE"

NODE=
if command -v node >/dev/null 2>&1; then
  MAJOR=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
  if [ "$MAJOR" -ge 22 ] 2>/dev/null; then NODE=$(command -v node); fi
fi
if [ -z "$NODE" ]; then
  NDIR="$CACHE/node-$NODE_VERSION-$OS-$ARCH"
  if [ ! -x "$NDIR/bin/node" ]; then
    command -v curl >/dev/null 2>&1 || { echo "curl is required for setup." >&2; exit 1; }
    mkdir -p "$CACHE"
    NAME="node-v$NODE_VERSION-$OS-$ARCH.tar.gz"
    BASE="https://nodejs.org/dist/v$NODE_VERSION"
    echo "Downloading Node.js $NODE_VERSION for setup..."
    curl -fL --retry 2 "$BASE/$NAME" -o "$CACHE/$NAME"
    EXPECTED=$(curl -fsL "$BASE/SHASUMS256.txt" | awk -v f="$NAME" '$2 == f {print $1}')
    if command -v sha256sum >/dev/null 2>&1; then ACTUAL=$(sha256sum "$CACHE/$NAME" | awk '{print $1}')
    else ACTUAL=$(shasum -a 256 "$CACHE/$NAME" | awk '{print $1}'); fi
    [ -n "$EXPECTED" ] && [ "$EXPECTED" = "$ACTUAL" ] || { echo "Node.js checksum verification failed." >&2; exit 1; }
    TMP="$CACHE/node-extract.$$"
    rm -rf "$TMP"; mkdir -p "$TMP"
    tar -xzf "$CACHE/$NAME" -C "$TMP" --strip-components=1
    rm -rf "$NDIR"; mv "$TMP" "$NDIR"; rm -f "$CACHE/$NAME"
  fi
  NODE="$NDIR/bin/node"
fi
exec "$NODE" "$BAGS_ROOT/app/setup.mjs" "$@"
