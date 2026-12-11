#!/bin/sh
# BAGS Portable AI launcher (Linux/macOS). Run as:  sh /path/to/start.sh
# Work happens in the folder you run it from. Extra arguments are passed to Claude/Codex.
set -eu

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
  *) echo "Unsupported computer: $(uname -s). Use start.bat on Windows." >&2; exit 1 ;;
esac
case $(uname -m) in
  x86_64|amd64) ARCH=x64 ;;
  aarch64|arm64) ARCH=arm64 ;;
  *) echo "Unsupported CPU: $(uname -m)" >&2; exit 1 ;;
esac
TARGET=$OS-$ARCH
export BAGS_CACHE="$CACHE"

ARCHIVE="$BAGS_ROOT/runtime/node/$TARGET.tar.gz"
if [ ! -f "$BAGS_ROOT/runtime/node/VERSION" ] || [ ! -f "$ARCHIVE" ]; then
  echo "Runtime for node on $TARGET is missing. Run \"sh setup.sh\" (or setup.bat on Windows) on a computer with internet." >&2
  exit 1
fi
NODE_VERSION=$(tr -d ' \r\n' < "$BAGS_ROOT/runtime/node/VERSION")
NDIR="$CACHE/node-$NODE_VERSION-$TARGET"
if [ ! -x "$NDIR/bin/node" ]; then
  mkdir -p "$CACHE"
  TMP="$CACHE/node-extract.$$"
  rm -rf "$TMP"; mkdir -p "$TMP"
  echo "Preparing Node.js $NODE_VERSION for this computer (first time only)..."
  if ! tar -xzf "$ARCHIVE" -C "$TMP" --strip-components=1; then
    rm -rf "$TMP"; echo "Could not unpack Node.js. Re-run setup." >&2; exit 1
  fi
  rm -rf "$NDIR"; mv "$TMP" "$NDIR"
fi
exec "$NDIR/bin/node" "$BAGS_ROOT/app/main.mjs" "$@"
