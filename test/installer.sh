#!/usr/bin/env bash
# Tests the steps of the installer with pretend system tools, so nothing is installed on this computer.
set -u
here="$(cd "$(dirname "$0")" && pwd)"; src="$here/.."
T="$(mktemp -d)"; bad=0
mkdir -p "$T/bin" "$T/state"
fake() { printf '#!/usr/bin/env bash\n%s\n' "$2" > "$T/bin/$1"; chmod +x "$T/bin/$1"; }
fake id 'case "$*" in "-u") echo ${FAKE_UID:-0};; "easyserver"|"easyserver-apps") [ -f $S/user ];; *) echo 990;; esac'
fake useradd 'echo "useradd $*" >> $S/log; touch $S/user'
fake usermod 'echo "usermod $*" >> $S/log'
fake sudo 'while [ "$1" != ssh ] && [ "$1" != scp ] && [ $# -gt 0 ]; do shift; done; exec "$@"'
# The pretend other server: a folder, and "has" says if EasyServer is there.
fake ssh 'echo "ssh $*" >> $S/log; case "$*" in *VERSION*) cat $S/has 2>/dev/null;; *"easyserver import"*) exit ${IMPORT:-0};; *media-folder*) cat > $S/films;; esac; exit 0'
fake scp 'echo "scp $*" >> $S/log'
fake chown 'exit 0'
fake uname 'echo ${FAKE_ARCH:-x86_64}'
fake hostname 'echo "192.168.1.20 172.17.0.1"'
fake dpkg 'echo amd64'
fake sleep 'exit 0'
fake ldconfig 'echo "libnvidia-ml.so.1 (libc6,x86-64) => /usr/lib/x86_64-linux-gnu/libnvidia-ml.so.1"'
fake ss 'for p in ${BUSY:-}; do case "$*" in *":$p"*) echo x;; esac; done'
fake findmnt 'echo /dev/mapper/vg-root'
fake lvs 'echo "  ubuntu-vg"'
fake vgs 'echo "  ${VGFREE:-0.00}"'
fake systemctl 'echo "systemctl $*" >> $S/log'
fake ufw 'echo "ufw $*" >> $S/log; [ "$1" = status ] && echo "Status: ${UFW:-inactive}"; exit 0'
fake apt-get 'echo "apt $*" >> $S/log; case "$*" in *docker-ce*|*docker.io*) cp $S/docker $B/docker;; esac; exit 0'
fake curl 'case "$*" in *api/hello*) [ -f $S/up ] && grep -q "$(cat $S/up)" <<<"$*" && echo "{\"app\":\"EasyServer\"}";; *Release*) [ -z "${NO_REPO:-}" ];; *) while [ $# -gt 1 ]; do [ "$1" = -o ] && echo key > "$2"; shift; done;; esac'
# "docker compose up" makes the site answer on its port, unless this version is marked broken.
cat > "$T/state/docker" <<'D'
#!/usr/bin/env bash
echo "docker $*" >> $S/log
case "$*" in
  info|"compose version"|pull*|build*) exit 0 ;;
  compose*up*) dir="$3"; rm -f $S/up; grep -q broken "$dir/app/VERSION" || sed -n 's/.*ES_PORT: "\(.*\)"/\1/p' "$dir/docker-compose.yml" > $S/up; exit 0 ;;
  compose*down*) rm -f $S/up ;;
  exec*pack*) for x in "$@"; do case "$x" in *.tar.gz) echo packed > "$x";; esac; done ;;
  exec*) exit 0 ;;
  inspect*) echo running ;;
  logs*) echo "pretend error" ;;
esac
D
chmod +x "$T/state/docker"
# The test starts on a computer without Docker, so a real one is hidden, and can never be touched.
clean="" n=0; IFS=: read -ra dirs <<<"$PATH"
for d in "${dirs[@]}"; do
  if [ -e "$d/docker" ] || [ -e "$d/nvidia-smi" ]; then n=$((n+1)); mkdir "$T/sys$n"; ln -s "$d"/* "$T/sys$n/"; rm -f "$T/sys$n/docker" "$T/sys$n/nvidia-smi"; d="$T/sys$n"; fi
  clean="$clean:$d"
done
PATH="${clean#:}"
export S="$T/state" B="$T/bin" PATH="$T/bin:$PATH" EASYSERVER_TEST_ROOT="$T/root" EASYSERVER_WAIT=1
is() { if eval "$2"; then echo "ok    $1"; else echo "FAIL  $1"; bad=$((bad+1)); fi; }
os() { mkdir -p "$T/root/etc"; printf '%b' "$1" > "$T/root/etc/os-release"; }
run() { out="$(bash "${from:-$src}/install.sh" 2>&1)"; rc=$?; }
O="$T/root/opt/easyserver"

os 'ID=fedora\nPRETTY_NAME="Fedora"\n'; run; is "other systems are refused" '[ $rc = 1 ] && grep -q "Ubuntu and Debian" <<<"$out"'
os 'ID=ubuntu\nVERSION_CODENAME=noble\nPRETTY_NAME="Ubuntu 24.04"\n'
FAKE_UID=1000 run; is "asks for sudo" '[ $rc = 1 ] && grep -q "with sudo" <<<"$out"'
FAKE_ARCH=armv7l run; is "32-bit is refused" '[ $rc = 1 ] && grep -q "64-bit" <<<"$out"'
is "refused tries leave nothing behind" '[ ! -e "$O" ] && [ ! -f "$S/user" ]'
export BUSY="8800" UFW=active
run; first="$out"
is "fresh install works" '[ $rc = 0 ] && grep -q "Done!" <<<"$out"'
is "Docker comes from its own source" 'grep -q "linux/ubuntu noble stable" "$T/root/etc/apt/sources.list.d/docker.list" && grep -q "docker-ce " "$S/log"'
is "a busy port is skipped" 'grep -q "http://192.168.1.20:8801" <<<"$out"'
code="$(cat "$O/data/setup-code")"
is "the code is shown and well formed" 'grep -q "$code" <<<"$out" && [[ "$code" =~ ^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$ ]]'
is "the firewall opens for home networks only" '[ "$(grep -c "ufw allow from" "$S/log")" = 4 ] && ! grep -q "ufw allow 8801" "$S/log"'
is "the engine is prepared before the switch" 'grep -n "docker build\|compose.*up" "$S/log" | head -1 | grep -q "easyserver-engine:" && [ -d "$O/apps" ] && grep -q "easyserver/apps:" "$O/docker-compose.yml"'
is "no disk tip when all is used" '! grep -q lvextend <<<"$out"'
is "app files are in place" '[ -f "$O/app/web/server.js" ] && [ -f "$O/app/agent/agent.js" ] && [ ! -e "$O/app.new" ] && [ -f "$T/root/usr/local/bin/easyserver" ]'
export BUSY="8801"
echo '{}' > "$O/data/auth.json"; rm "$O/data/setup-code"; run
is "update keeps port and settings, makes no new code" '[ $rc = 0 ] && grep -q "up to date" <<<"$out" && grep -q ":8801" <<<"$out" && [ -f "$O/data/auth.json" ] && [ ! -f "$O/data/setup-code" ]'
cp -r "$src" "$T/new"; echo "9 broken" > "$T/new/VERSION"; from="$T/new" run
is "a broken update goes back to the old version" '[ $rc = 1 ] && grep -q "earlier version is back" <<<"$out" && ! grep -q broken "$O/app/VERSION" && [ -f "$S/up" ] && [ ! -e "$O/app.old" ]'
es() { bash "$T/root/usr/local/bin/easyserver" "$@" 2>&1; }
is "the Restart button is prepared" 'grep -q "PathExists=.*/run/restart-wanted" "$T/root/etc/systemd/system/easyserver-restart.path" && grep -q "enable --now easyserver-update.path easyserver-restart.path" "$S/log"'
mkdir -p "$O/run"; date +%s > "$O/run/restart-wanted"; es restart-server >/dev/null; is "a fresh wish restarts the server" 'grep -q "systemctl reboot" "$S/log" && [ ! -e "$O/run/restart-wanted" ]'
sed -i "/reboot/d" "$S/log"; echo 1000 > "$O/run/restart-wanted"; es restart-server >/dev/null; is "an old wish does nothing" '! grep -q "systemctl reboot" "$S/log" && [ ! -e "$O/run/restart-wanted" ]'
es restart-server >/dev/null 2>&1; is "no wish, no restart" '! grep -q "systemctl reboot" "$S/log"'
is "the Update button is prepared" 'grep -q "PathExists=.*/run/update-wanted" "$T/root/etc/systemd/system/easyserver-update.path" && grep -q "enable --now easyserver-update.path" "$S/log"'
printf 'echo "download ok"\necho 7.7.7 > "%s/app/VERSION"\n' "$O" > "$O/app/get.sh"; keep="$(cat "$O/app/VERSION")"; mkdir -p "$O/run"; touch "$O/run/update-wanted"; es update-from-site >/dev/null
is "the button updates and says so" 'grep -q "\"state\": \"done\".*\"to\": \"7.7.7\"" "$O/run/update.json" && [ ! -e "$O/run/update-wanted" ]'
printf 'echo "It \\"broke\\" here."; exit 1\n' > "$O/app/get.sh"; es update-from-site >/dev/null; is "a failed update gives its reason" 'node -e "const j=JSON.parse(require(\"fs\").readFileSync(process.argv[1]));process.exit(j.state===\"failed\"&&j.text===\"It broke here.\"?0:1)" "$O/run/update.json"'
echo "$keep" > "$O/app/VERSION"; rm -f "$O/run/update.json"
sed -i 's/ES_UID: "[0-9]*"/ES_UID: "1234"/' "$O/docker-compose.yml"; run; is "an update keeps the owner of the files" 'grep -q "ES_UID: \"1234\"" "$O/docker-compose.yml"'
is "status" 'es status | grep -q "site answers: http://192.168.1.20:8801"'
is "apps get a user that cannot sign in" 'grep -q "useradd.*nologin easyserver-apps\|useradd.*nologin easyserver$" "$S/log" && grep -q "ES_GID" "$O/docker-compose.yml"'
SUDO_USER=anna run; is "whoever installs can open the media folder" 'grep -q "usermod -aG easyserver-apps anna" "$S/log"'
printf '{\n  "storage": "%s"\n}\n' "$T/disk/easyserver" > "$O/data/config.json"; mkdir -p "$T/disk/easyserver/media/movies"
(cd "$T"; es export box > /dev/null); is "export makes one file" '[ -s "$T/box.tar.gz" ] && grep -q "ask.js pack $T/box.tar.gz $T/disk/easyserver" "$S/log"'
is "import asks first" 'echo no | es import "$T/box.tar.gz" | grep -q "Nothing was changed" && ! grep -q "ask.js unpack" "$S/log"'
is "import tells how to go on" 'echo yes | es import "$T/box.tar.gz" | grep -q "password from the old server" && grep -q "ask.js unpack $T/box.tar.gz" "$S/log"'
is "import wants a file" 'es import /no/such | grep -q "There is no file"'
is "move wants an address" 'es move | grep -q "Where to" && es move "a@b;reboot" | grep -q "not right" && es move "-oProxyCommand=x@y" | grep -q "not right"'
is "move needs EasyServer over there" 'es move anna@new | grep -q "not on that server yet"'
echo 0.6.1 > "$S/has"; is "move sends one file and takes it away here" 'es move anna@new </dev/null | grep -q "^Done" && grep -q "scp.*anna@new:easyserver-moving.tar.gz" "$S/log" && [ ! -e "$O/moving.tar.gz" ]'
is "move says when the other one refuses" 'IMPORT=1 es move anna@new | grep -q "did not take it"'
echo film > "$T/disk/easyserver/media/movies/a.mkv"; is "films go only when asked" 'rm -f "$S/films"; echo no | es move anna@new | grep -q "^Done" && [ ! -e "$S/films" ] && echo yes | es move anna@new | grep -q "Copied" && tar -tf "$S/films" | grep -q a.mkv'
said="$(es password)"; is "password gives a code" '[ -s "$O/data/setup-code" ] && grep -q "$(cat "$O/data/setup-code")" <<<"$said"'
is "code shows the same code" 'es code | grep -q "$(cat "$O/data/setup-code")"'
mkdir -p "$O/run"; echo "site 8801" > "$O/run/locked"; is "status says that it is locked" 'es status | grep -q "locked: only through Tailscale"'
run; is "an update says that it is locked" 'grep -q "It is locked" <<<"$out" && [ -f "$O/run/locked" ]'
is "unlock opens it again" 'es unlock | grep -q "Open to your home network again: http://192.168.1.20:8801" && [ ! -e "$O/run/locked" ]'
is "uninstall can be cancelled" 'echo no | es uninstall | grep -q "Nothing was removed" && [ -d "$O/app" ]'
is "uninstall keeps the settings" 'echo yes | es uninstall | grep -q "Removed" && [ ! -e "$O/app" ] && [ -f "$O/data/auth.json" ]'
rm -f "$T/bin/docker"; export NO_REPO=1 BUSY=""; os 'ID=linuxmint\nID_LIKE="ubuntu debian"\nUBUNTU_CODENAME=zz\nVERSION_CODENAME=mint\n'; run
is "without Docker's own package it uses the system's" '[ $rc = 0 ] && grep -q "docker.io docker-compose-v2" "$S/log"'
fake nvidia-smi 'exit 0'; VGFREE=19.00 run; is "unused disk space gives a tip" 'grep -q "19 GB" <<<"$out" && grep -q "lvextend -r -l +100%FREE /dev/mapper/vg-root" <<<"$out"'; is "graphics card is lent to the agent" 'grep -q "nvidia-smi:ro" "$O/docker-compose.yml" && ! grep -q "devices:" "$O/docker-compose.yml"'
cp "$O/docker-compose.yml" "${KEEP:-/dev/null}" 2>/dev/null
rm -rf "${T:?}"
[ $bad = 0 ] && echo "ALL PASSED" || { echo "$bad FAILED"; echo "$first"; echo "--- last:"; echo "$out"; exit 1; }
