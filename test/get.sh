#!/usr/bin/env bash
# Tests the download script and the release, with a pretend GitHub in a folder.
set -u
here="$(cd "$(dirname "$0")/.." && pwd)"; T="$(mktemp -d)"; bad=0; out=""; rc=0
is() { if eval "$2"; then echo "ok    $1"; else echo "FAIL  $1"; bad=$((bad+1)); echo "$out" | tail -5; fi; }
mkdir -p "$T/src" "$T/bin" "$T/hub/latest/download" "$T/root/opt/easyserver/app"
cp -r "$here"/{web,agent,engine,tools,install.sh,easyserver,get.sh,VERSION,SOURCE,LICENSE,README.md,CHANGELOG.md} "$T/src/"
out="$(sed -i 's#github.com/[^/]*/#github.com/OWNER/#' "$T/src/SOURCE"; bash "$T/src/tools/release.sh" 2>&1)"; is "no release before the project has its place" 'grep -q OWNER <<<"$out"'
sed -i 's#github.com/[^/]*/#github.com/test/#g' "$T/src/SOURCE" "$T/src/get.sh"
# The installer itself has its own test. Here it only says that it ran.
echo 'echo "INSTALLED $(cat "$(dirname "$0")/VERSION")"; exit ${BREAK:-0}' > "$T/src/install.sh"
v="$(tr -d '\r\n' < "$T/src/VERSION")"
out="$(bash "$T/src/tools/release.sh" v0.0.1 2>&1)"; is "a tag with another version is refused" 'grep -q "The tag is" <<<"$out"'
out="$(bash "$T/src/tools/release.sh" "v$v" 2>&1)"; is "a release is made" '[ -s "$T/src/dist/easyserver.tar.gz" ] && [ -s "$T/src/dist/get.sh" ]'
is "latest.json can be read, with notes" 'node -e "const j=JSON.parse(require(\"fs\").readFileSync(process.argv[1]));process.exit(j.version===process.argv[2]&&j.notes.length&&/^[0-9a-f]{64}$/.test(j.sha256)?0:1)" "$T/src/dist/latest.json" "$v"'
is "tests and tools are not in the download" '! tar -tzf "$T/src/dist/easyserver.tar.gz" | grep -qE "/(test|tools|docs)/"'
mkdir -p "$T/hub/download/v$v"; cp "$T/src/dist/latest.json" "$T/hub/latest/download/"; cp "$T/src/dist/easyserver.tar.gz" "$T/hub/download/v$v/"
printf '#!/usr/bin/env bash\necho ${FAKE_UID:-0}\n' > "$T/bin/id"
printf '#!/usr/bin/env bash\nwhile [ $# -gt 1 ]; do [ "$1" = -o ] && o="$2"; shift; done\ncp "${1/https:\\/\\/github.com\\/test\\/easyserver\\/releases/$HUB}" "$o" 2>/dev/null\n' > "$T/bin/curl"
command -v flock >/dev/null || printf '#!/usr/bin/env bash\nexit 0\n' > "$T/bin/flock"
chmod +x "$T/bin/"*; export PATH="$T/bin:$PATH" HUB="$T/hub" EASYSERVER_TEST_ROOT="$T/root" TMPDIR="$T" EASYSERVER_LOCK="$T/lock"
get() { out="$(bash "$T/src/get.sh" "$@" 2>&1 < /dev/null)"; rc=$?; }
FAKE_UID=1000 get; is "asks for sudo" '[ $rc = 1 ] && grep -q "with sudo" <<<"$out"'
get; is "one command downloads and installs" '[ $rc = 0 ] && grep -q "INSTALLED $v" <<<"$out"'
out="$(cat "$T/src/get.sh" | bash 2>&1)"; is "it works through a pipe" 'grep -q "INSTALLED $v" <<<"$out"'
out="$(head -c 1500 "$T/src/get.sh" | bash 2>&1)"; is "half a script does nothing" '! grep -q INSTALLED <<<"$out"'
echo "$v" > "$T/root/opt/easyserver/app/VERSION"; get update; is "the newest version is not installed again" '[ $rc = 0 ] && grep -q "is the newest" <<<"$out" && ! grep -q INSTALLED <<<"$out"'
echo 99.0.0 > "$T/root/opt/easyserver/app/VERSION"; get update; is "an update never goes to an older version" '! grep -q INSTALLED <<<"$out"'
echo 0.0.9 > "$T/root/opt/easyserver/app/VERSION"; get update; is "an update installs" 'grep -q "INSTALLED $v" <<<"$out"'
BREAK=1 get update; is "a failed installation is a failure" '[ $rc = 1 ]'
echo x >> "$T/hub/download/v$v/easyserver.tar.gz"; get; is "a damaged download is refused" '[ $rc = 1 ] && grep -q "damaged" <<<"$out" && ! grep -q INSTALLED <<<"$out"'
echo '<html>' > "$T/hub/latest/download/latest.json"; get; is "a strange answer is refused" '[ $rc = 1 ] && grep -q "not right" <<<"$out"'
rm "$T/hub/latest/download/latest.json"; get; is "no internet is explained" '[ $rc = 1 ] && grep -q "has internet" <<<"$out"'
is "nothing is left behind" '! ls -d "$T"/tmp.* 2>/dev/null'
rm -rf "${T:?}"; [ $bad = 0 ] && echo "ALL PASSED" || { echo "$bad FAILED"; exit 1; }
