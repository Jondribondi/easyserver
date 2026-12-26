#!/usr/bin/env bash
# Makes the files of a release in dist/. GitHub runs this when a version tag is pushed.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
version="$(tr -d '\r\n' < VERSION)"; source="$(tr -d '\r\n' < SOURCE)"
die() { echo "$*" >&2; exit 1; }
[[ "$version" =~ ^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$ ]] || die "VERSION is not like 1.2.3"
case "$source" in */OWNER/*) die "SOURCE still has OWNER in it" ;; esac
grep -qF "$source" get.sh || die "get.sh and SOURCE do not name the same place"
[ -z "${1:-}" ] || [ "$1" = "v$version" ] || die "The tag is $1, but VERSION says $version"
notes="$(awk -v v="## $version" '$0 == v {on=1; next} /^## / {on=0} on && /^- / {print substr($0, 3)}' CHANGELOG.md)"
[ -n "$notes" ] || die "CHANGELOG.md says nothing about $version"
rm -rf dist; mkdir -p dist/easyserver
cp -r web agent engine install.sh easyserver get.sh VERSION SOURCE LICENSE README.md dist/easyserver/
tar -C dist --sort=name --owner=0 --group=0 --numeric-owner --mtime='2026-01-01' -czf dist/easyserver.tar.gz easyserver; rm -r dist/easyserver
cp get.sh dist/get.sh; printf '%s\n' "$notes" | sed 's/^/- /' > dist/notes.md
{ printf '{\n  "version": "%s",\n  "sha256": "%s",\n  "notes": [\n' "$version" "$(sha256sum dist/easyserver.tar.gz | cut -d' ' -f1)"
  printf '%s\n' "$notes" | sed 's/\\/\\\\/g; s/"/\\"/g; s/.*/    "&"/; $!s/$/,/'; printf '  ]\n}\n'; } > dist/latest.json
echo "Release $version is in dist/"
