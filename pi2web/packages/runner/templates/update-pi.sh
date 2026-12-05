#!/bin/sh
# update-pi.sh: pi {{PI_VERSION}} for this user's npm, made by a Pi2Web
# orchestrator (Settings › Remote). npm fetches the package; its SHA-256 is
# checked before it is installed (`npm install -g --ignore-scripts`). pi
# installed another way (pi.dev's installer, a system package) is left alone
# unless --force is given.
set -eu
umask 022

PI_PACKAGE='@earendil-works/pi-coding-agent'
PI_VERSION='{{PI_VERSION}}'
PI_SHA256='{{PI_SHA256}}'

say() { printf '%s\n' "$*"; }
fail() { printf 'update-pi.sh: %s\n' "$*" >&2; exit 1; }

FORCE=0
FROM_RUNNER=0
for arg do
  case $arg in
    --force) FORCE=1 ;;
    --from-runner) FROM_RUNNER=1 ;;
    *) fail "Unknown argument $arg; the only option is --force." ;;
  esac
done

[ "$(id -u)" -ne 0 ] || [ $FROM_RUNNER -eq 1 ] || [ "${P2W_RUNNER_ALLOW_ROOT:-}" = 1 ] || fail "Run this as the user the runner runs as, not as root (in a container: P2W_RUNNER_ALLOW_ROOT=1)."
NODE=$(command -v node || true)
[ -n "$NODE" ] || fail "Node.js is missing."
command -v npm >/dev/null 2>&1 || fail "npm is missing (it comes with Node.js)."

version_of() { "$1" --version 2>/dev/null | sed -n 's/.*\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\).*/\1/p' | head -n 1; }

PI=$(command -v pi || true)
if [ -n "$PI" ] && [ "$(version_of "$PI")" = "$PI_VERSION" ]; then
  say "pi $PI_VERSION is installed already."
  exit 0
fi
PREFIX=$(npm prefix -g)
if [ -n "$PI" ] && [ $FORCE -eq 0 ]; then
  case "$PI" in
    "$PREFIX"/*) ;;
    *) fail "pi at $PI was not installed with this npm ($PREFIX). Update it the way it was installed, or run again with --force." ;;
  esac
fi

TMP=$(mktemp -d "${TMPDIR:-/tmp}/p2w-pi.XXXXXX")
trap 'rm -rf "$TMP"' EXIT
npm pack "$PI_PACKAGE@$PI_VERSION" --pack-destination "$TMP" --silent >/dev/null
FILE=$(ls "$TMP"/*.tgz 2>/dev/null | head -n 1)
[ -n "$FILE" ] || fail "npm did not fetch $PI_PACKAGE@$PI_VERSION."
SUM=$("$NODE" -e 'process.stdout.write(require("crypto").createHash("sha256").update(require("fs").readFileSync(process.argv[1])).digest("hex"))' "$FILE")
[ "$SUM" = "$PI_SHA256" ] || fail "$PI_PACKAGE@$PI_VERSION does not match its SHA-256 ($SUM). Nothing was installed."
npm install -g --ignore-scripts --no-audit --no-fund "$FILE" >/dev/null
NOW=$(version_of "$PREFIX/bin/pi")
[ "$NOW" = "$PI_VERSION" ] || fail "pi reports ${NOW:-no version} after the install, not $PI_VERSION."
say "pi $PI_VERSION is installed ($PREFIX/bin/pi). Sessions started from now on use it."
