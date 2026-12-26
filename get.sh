#!/usr/bin/env bash
# Downloads the newest EasyServer, checks the download, and installs it.
#   curl -fsSL https://github.com/Jondribondi/easyserver/releases/latest/download/get.sh | sudo bash
# Everything is inside main(), so a half download of this file does nothing.
set -euo pipefail
main() {
  local source="${EASYSERVER_SOURCE:-https://github.com/Jondribondi/easyserver/releases}" dir="${EASYSERVER_TEST_ROOT:-}/opt/easyserver"
  stop() { printf '\n%s\n' "$*" >&2; exit 1; }
  [ "$(id -u)" = 0 ] || stop "Please run this with sudo."
  # -q has to come first: it skips a .curlrc of the user
  if command -v curl >/dev/null; then get() { curl -q -fsSL --retry 2 --connect-timeout 15 -o "$2" "$1"; }
  elif command -v wget >/dev/null; then get() { wget -q -T 30 -O "$2" "$1"; }
  else stop "This needs curl. Install it with:  sudo apt install curl"; fi
  command -v tar >/dev/null || stop "This needs tar. Install it with:  sudo apt install tar"

  # The braces matter: without them, every later error message would be thrown away too.
  local lock="${EASYSERVER_LOCK:-/run/easyserver-install.lock}"; { exec 9>"$lock"; } 2>/dev/null || stop "The file $lock could not be made. Is the system disk full?"
  flock -n 9 || stop "EasyServer is already being installed or updated. Wait until that is done."
  tmp="$(mktemp -d)"; trap 'rm -rf "${tmp:?}"' EXIT

  get "$source/latest/download/latest.json" "$tmp/latest.json" || stop "The newest version could not be looked up. Check that the server has internet, then try again."
  local version sum have=""
  version="$(sed -n 's/^ *"version": *"\([0-9]\{1,4\}\.[0-9]\{1,4\}\.[0-9]\{1,4\}\)",\{0,1\}$/\1/p' "$tmp/latest.json" | head -1)"
  sum="$(sed -n 's/^ *"sha256": *"\([0-9a-f]\{64\}\)",\{0,1\}$/\1/p' "$tmp/latest.json" | head -1)"
  if [ -z "$version" ] || [ -z "$sum" ]; then stop "The answer about the newest version is not right. Nothing was changed."; fi
  if [ "${1:-}" = update ] && [ -f "$dir/app/VERSION" ]; then
    have="$(cat "$dir/app/VERSION")"
    if [ "$(printf '%s\n%s\n' "$have" "$version" | sort -V | tail -1)" = "$have" ]; then echo "EasyServer $have is the newest version."; return 0; fi
  fi
  echo "Downloading EasyServer $version"
  get "$source/download/v$version/easyserver.tar.gz" "$tmp/easyserver.tar.gz" || stop "The download failed. Nothing was changed. Try again later."
  echo "$sum  $tmp/easyserver.tar.gz" | sha256sum -c --status || stop "The download was damaged, so it was not used. Nothing was changed. Try again later."
  mkdir "$tmp/new"; tar -xzf "$tmp/easyserver.tar.gz" -C "$tmp/new" --no-same-owner
  [ "$(cat "$tmp/new/easyserver/VERSION" 2>/dev/null)" = "$version" ] || stop "The download is not complete. Nothing was changed."
  bash "$tmp/new/easyserver/install.sh" 9>&- </dev/null || exit 1
}
main "$@"
