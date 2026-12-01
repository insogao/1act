#!/bin/sh
# Install (or update) 1Act on macOS, then open its setup window. Idempotent.
#   sh scripts/install.sh            install, or just open 1Act if it is already installed
#   sh scripts/install.sh --update   download and install the latest release
#   sh scripts/install.sh --source   build from source instead (needs git, Xcode CLT, Node 20+)
# It downloads the signed + notarized DMG from GitHub Releases, installs 1Act.app into
# /Applications (falls back to ~/Applications) and opens it. On launch 1Act installs the
# `1act` command (~/.1act/bin/1act, ~/.local/bin/1act) and links its skill into your AI agents.
set -eu

REPO="insogao/1act"
APP_NAME="1Act.app"
CLI="$HOME/.1act/bin/1act"
MODE="${1:-}"

log() { printf '%s\n' "$*" >&2; }
die() { log "error: $*"; exit 1; }

[ "$(uname -s)" = "Darwin" ] || die "1Act supports macOS only"

installed_app() {
  for p in "/Applications/$APP_NAME" "$HOME/Applications/$APP_NAME" "$HOME/.1act/$APP_NAME"; do
    [ -d "$p" ] && { printf '%s\n' "$p"; return 0; }
  done
  return 1
}

open_app() {
  # The setup window asks for macOS permissions and connects the Chrome extension.
  open "$1" --args --setup
  log "1Act is open. Finish its setup window, then run: $CLI doctor"
}

if [ -z "$MODE" ] && APP="$(installed_app)"; then
  log "1Act is already installed at $APP. Opening it (rerun with --update for the latest release)."
  open_app "$APP"
  exit 0
fi

install_from_release() {
  case "$(uname -m)" in arm64) ARCH=arm64 ;; *) ARCH=x64 ;; esac
  URL="https://github.com/$REPO/releases/latest/download/1Act-$ARCH.dmg"
  TMP="$(mktemp -d)"; MNT=""
  cleanup() { [ -n "$MNT" ] && hdiutil detach -quiet "$MNT" 2>/dev/null || true; rm -rf "$TMP"; }
  trap cleanup EXIT INT TERM
  log "Downloading $URL"
  attempt=1
  until curl -fL --retry 2 -o "$TMP/1Act.dmg" "$URL"; do
    [ "$attempt" -ge 3 ] && return 1
    attempt=$((attempt + 1)); sleep 2
  done
  MNT="$TMP/mnt"; mkdir -p "$MNT"
  hdiutil attach -quiet -nobrowse -readonly -mountpoint "$MNT" "$TMP/1Act.dmg"
  DEST="/Applications"
  [ -w "$DEST" ] || DEST="$HOME/Applications"
  mkdir -p "$DEST"
  # Quit a running 1Act so the bundle can be replaced; it is a background service and restarts on demand.
  osascript -e 'tell application id "com.1act.agent" to quit' >/dev/null 2>&1 || true
  rm -rf "$DEST/$APP_NAME"
  ditto "$MNT/$APP_NAME" "$DEST/$APP_NAME"
  APP="$DEST/$APP_NAME"
  log "Installed $APP"
}

install_from_source() {
  SRC="${ONEACT_SRC:-$HOME/.1act/src}"
  for c in git swiftc node npm; do command -v "$c" >/dev/null 2>&1 || die "missing $c (git/swiftc: xcode-select --install; node: https://nodejs.org)"; done
  if [ -d "$SRC/.git" ]; then git -C "$SRC" pull --ff-only; else git clone --depth 1 "https://github.com/$REPO.git" "$SRC"; fi
  (cd "$SRC" && npm install --no-audit --no-fund && npm run build)
  APP="$HOME/.1act/$APP_NAME"
}

if [ "$MODE" = "--source" ]; then
  install_from_source
elif ! install_from_release; then
  log "Release download failed; building from source instead."
  install_from_source
fi
[ -d "$APP" ] || die "install finished but $APP is missing"
open_app "$APP"
