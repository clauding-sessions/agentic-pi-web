#!/bin/sh
# {{SCRIPT}}: pi2web-runner {{VERSION}} for this user, made by a Pi2Web
# orchestrator (Settings › Remote). The runner archive is at the end of this
# file; its SHA-256 is checked before anything is unpacked. Nothing is fetched
# from the network, nothing needs root.
#
#   printf '%s\n' '<invitation>' | sh install-runner.sh [--folder <dir> …] [--no-service]
#       installs, pairs with the invitation from stdin (`pi2web-runner pair`;
#       never an argument, the process list would show it) and sets up the
#       user service (systemd --user or launchd)
#   sh update-runner.sh
#       stages the new version: it starts once on trial and becomes current
#       when it has reached the orchestrator; otherwise the old one runs again
set -eu
umask 077

MODE='{{MODE}}'
VERSION='{{VERSION}}'
ARCHIVE_SHA256='{{SHA256}}'
MIN_NODE='{{MIN_NODE}}'

say() { printf '%s\n' "$*"; }
fail() { printf '%s: %s\n' "{{SCRIPT}}" "$*" >&2; exit 1; }
quote() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }

NO_SERVICE=0
FROM_RUNNER=0
for arg do
  shift
  case $arg in
    --no-service) NO_SERVICE=1 ;;
    --from-runner) FROM_RUNNER=1 ;;
    *) set -- "$@" "$arg" ;;
  esac
done
[ "$MODE" = install ] || [ $# -eq 0 ] || fail "update-runner.sh takes no arguments."

[ "$(id -u)" -ne 0 ] || [ $FROM_RUNNER -eq 1 ] || [ "${P2W_RUNNER_ALLOW_ROOT:-}" = 1 ] || fail "Run this as the user the runner runs as, not as root (in a container: P2W_RUNNER_ALLOW_ROOT=1)."
case "$(uname -s)" in
  Linux) OS=linux ;;
  Darwin) OS=darwin ;;
  *) fail "pi2web-runner runs on Linux and macOS only." ;;
esac
[ -f "$0" ] || fail "Run the file itself: sh {{SCRIPT}}"

# How to get Node.js here (T12.7/3): the script does not install it. Distribution packages are
# often older than needed; NodeSource and nvm give current versions without changing the system's.
node_hint() {
  if [ "$OS" = darwin ]; then say "Install it with Homebrew (brew install node) or the installer from nodejs.org."
  elif command -v apt-get >/dev/null 2>&1; then say "Install it from NodeSource (https://github.com/nodesource/distributions) or with nvm (https://github.com/nvm-sh/nvm); Debian's and Ubuntu's own package is often older."
  elif command -v dnf >/dev/null 2>&1; then say "Install it with sudo dnf install nodejs (Fedora 41 or newer has version 22), from NodeSource or with nvm (https://github.com/nvm-sh/nvm)."
  elif command -v pacman >/dev/null 2>&1; then say "Install it with sudo pacman -S nodejs npm."
  elif command -v apk >/dev/null 2>&1; then say "Install it with sudo apk add nodejs npm (Alpine 3.21 or newer has version 22)."
  elif command -v zypper >/dev/null 2>&1; then say "Install it with sudo zypper install nodejs22, or with nvm (https://github.com/nvm-sh/nvm)."
  else say "Install it with nvm (https://github.com/nvm-sh/nvm) or from nodejs.org."
  fi
}

NODE=${P2W_NODE:-$(command -v node || true)}
[ -n "$NODE" ] || fail "Node.js $MIN_NODE or newer is needed. $(node_hint)"
"$NODE" -e 'const v=(s)=>s.split(".").map(Number);const [a,b]=[v(process.versions.node),v(process.argv[1])];for(let i=0;i<3;i++)if(a[i]!==b[i])process.exit(a[i]>b[i]?0:1)' "$MIN_NODE" ||
  fail "Node.js $("$NODE" --version) is too old; $MIN_NODE or newer is needed. $(node_hint)"
command -v tar >/dev/null 2>&1 || fail "tar is missing."

if [ -n "${P2W_RUNNER_HOME:-}" ]; then HOME_DIR=$P2W_RUNNER_HOME
elif [ "$OS" = darwin ]; then HOME_DIR="$HOME/Library/Application Support/pi2web-runner/app"
else
  case "${XDG_DATA_HOME:-}" in /*) HOME_DIR="$XDG_DATA_HOME/pi2web-runner" ;; *) HOME_DIR="$HOME/.local/share/pi2web-runner" ;; esac
fi
RUNNER="$HOME_DIR/bin/pi2web-runner"
trap 'rm -rf "$HOME_DIR/versions/.new-$$"' EXIT

sha256() { "$NODE" -e 'process.stdout.write(require("crypto").createHash("sha256").update(require("fs").readFileSync(process.argv[1])).digest("hex"))' "$1"; }

# Unpacks this script's archive into versions/$VERSION and checks that it starts.
unpack() {
  mkdir -p "$HOME_DIR/versions" "$HOME_DIR/bin"
  chmod 700 "$HOME_DIR"
  NEW="$HOME_DIR/versions/.new-$$"
  rm -rf "$NEW"
  mkdir "$NEW"
  "$NODE" -e 'const fs=require("fs");const s=fs.readFileSync(process.argv[1],"latin1");const i=s.lastIndexOf("\n__P2W_ARCHIVE__\n");if(i<0)process.exit(2);fs.writeFileSync(process.argv[2],Buffer.from(s.slice(i+17),"base64"))' "$0" "$NEW/runner.tgz" ||
    { rm -rf "$NEW"; fail "This script has no runner archive."; }
  if [ "$(sha256 "$NEW/runner.tgz")" != "$ARCHIVE_SHA256" ]; then
    rm -rf "$NEW"
    fail "The runner archive does not match its SHA-256: the script was damaged or changed. Nothing was installed."
  fi
  tar -xzf "$NEW/runner.tgz" -C "$NEW"
  DEST="$HOME_DIR/versions/$VERSION"
  rm -rf "$DEST"
  mv "$NEW/pi2web-runner" "$DEST"
  rm -rf "$NEW"
  STARTS=$("$NODE" "$DEST/packages/runner/src/cli.ts" version 2>&1) || STARTS="failed: $STARTS"
  if [ "$STARTS" != "$VERSION" ]; then
    rm -rf "$DEST"
    fail "pi2web-runner $VERSION does not start here ($STARTS). Nothing changed."
  fi
}

# The command the service runs: the confirmed version, or a staged one once on trial.
write_launcher() {
  cat > "$RUNNER.new" <<EOF
#!/bin/sh
# pi2web-runner, written by install-runner.sh and update-runner.sh. A staged
# version (next) starts once on trial; it becomes current when it has reached
# the orchestrator. If it stops before that, the current one starts again.
NODE=$(quote "$NODE")
HOME_DIR=$(quote "$HOME_DIR")
if [ "\${1:-}" = start ] && [ -L "\$HOME_DIR/next" ]; then
  if [ -f "\$HOME_DIR/trying" ]; then
    mv -f "\$HOME_DIR/trying" "\$HOME_DIR/update-failed"
    rm -f "\$HOME_DIR/next"
  else
    basename "\$(readlink "\$HOME_DIR/next")" > "\$HOME_DIR/trying"
    exec "\$NODE" "\$HOME_DIR/next/packages/runner/src/cli.ts" "\$@"
  fi
fi
exec "\$NODE" "\$HOME_DIR/current/packages/runner/src/cli.ts" "\$@"
EOF
  chmod 755 "$RUNNER.new"
  mv -f "$RUNNER.new" "$RUNNER"
}

uid=$(id -u)
service_on() {
  if [ "$OS" = linux ]; then
    command -v systemctl >/dev/null 2>&1 && systemctl --user is-enabled --quiet pi2web-runner 2>/dev/null
  else
    launchctl print "gui/$uid/dev.pi2web.runner" >/dev/null 2>&1
  fi
}

setup_service() {
  if [ "$OS" = linux ]; then
    if ! command -v systemctl >/dev/null 2>&1 || ! systemctl --user show-environment >/dev/null 2>&1; then
      say "systemd --user is not available here. Start the runner with: pi2web-runner start"
      return
    fi
    UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
    (umask 022 && mkdir -p "$UNIT_DIR")
    "$RUNNER" service systemd > "$UNIT_DIR/pi2web-runner.service"
    systemctl --user daemon-reload
    systemctl --user enable pi2web-runner >/dev/null
    systemctl --user restart pi2web-runner
    say "The runner runs as the systemd user service pi2web-runner."
    say "To keep it running without a login: loginctl enable-linger \"\$USER\""
  else
    PLIST="$HOME/Library/LaunchAgents/dev.pi2web.runner.plist"
    (umask 022 && mkdir -p "$HOME/Library/LaunchAgents")
    "$RUNNER" service launchd > "$PLIST"
    launchctl bootout "gui/$uid/dev.pi2web.runner" >/dev/null 2>&1 || true
    launchctl bootstrap "gui/$uid" "$PLIST"
    say "The runner runs as the launchd agent dev.pi2web.runner."
  fi
}

restart_service() {
  if [ "$OS" = linux ]; then systemctl --user restart pi2web-runner
  else launchctl kickstart -k "gui/$uid/dev.pi2web.runner"
  fi
}

if [ "$MODE" = install ]; then
  if [ -L "$HOME_DIR/current" ]; then
    CURRENT=$(basename "$(readlink "$HOME_DIR/current")")
    [ "$CURRENT" = "$VERSION" ] || fail "pi2web-runner $CURRENT is installed already; update it with update-runner.sh."
  else
    unpack
    ln -sfn "versions/$VERSION" "$HOME_DIR/current"
  fi
  write_launcher
  BIN_DIR=${P2W_BIN_DIR:-$HOME/.local/bin}
  (umask 022 && mkdir -p "$BIN_DIR")
  if [ -e "$BIN_DIR/pi2web-runner" ] && [ ! -L "$BIN_DIR/pi2web-runner" ]; then
    say "$BIN_DIR/pi2web-runner exists and is not ours; the runner is $RUNNER."
  else
    ln -sfn "$RUNNER" "$BIN_DIR/pi2web-runner"
  fi
  case ":$PATH:" in *":$BIN_DIR:"*) ;; *) say "Add $BIN_DIR to PATH to call pi2web-runner by name." ;; esac
  say "pi2web-runner $VERSION is installed in $HOME_DIR."
  command -v pi >/dev/null 2>&1 || say "pi is not installed yet: run update-pi.sh from Settings › Remote, or install it from pi.dev."
  [ $# -eq 0 ] || "$RUNNER" pair "$@"
  if [ $NO_SERVICE -eq 0 ]; then setup_service; else say "Start the runner with: pi2web-runner start"; fi
  exit 0
fi

[ -L "$HOME_DIR/current" ] || fail "pi2web-runner is not installed in $HOME_DIR; run install-runner.sh first."
CURRENT=$(basename "$(readlink "$HOME_DIR/current")")
if [ "$CURRENT" = "$VERSION" ]; then
  rm -f "$HOME_DIR/next" "$HOME_DIR/trying"
  say "pi2web-runner $VERSION is installed already."
  exit 0
fi
unpack
write_launcher
for old in "$HOME_DIR"/versions/*; do
  name=$(basename "$old")
  [ "$name" = "$CURRENT" ] || [ "$name" = "$VERSION" ] || rm -rf "$old"
done
rm -f "$HOME_DIR/trying" "$HOME_DIR/update-failed"
ln -sfn "versions/$VERSION" "$HOME_DIR/next"
say "Staged pi2web-runner $VERSION (now $CURRENT). It becomes current once it has started and reached the orchestrator."
[ $FROM_RUNNER -eq 0 ] || exit 0
if service_on; then
  restart_service
  say "The runner service restarts with $VERSION."
else
  say "Restart the runner (pi2web-runner start) to switch to $VERSION."
fi
exit 0
__P2W_ARCHIVE__
