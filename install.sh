#!/usr/bin/env bash
# Installs EasyServer, or updates it when it is already there:
#   sudo bash install.sh
# Works on Ubuntu and Debian, and on systems made from them. It installs Docker if that is missing.
# Apps that already run on the server are left alone.
set -Eeuo pipefail
trap 'echo; echo "The installation stopped at line $LINENO: $BASH_COMMAND" >&2; echo "Your own apps and files were not changed. You can run the installer again." >&2' ERR

ROOT="${EASYSERVER_TEST_ROOT:-}"        # for tests only
DIR="$ROOT/opt/easyserver"
CMD="$ROOT/usr/local/bin/easyserver"
IMAGE="node:22-bookworm-slim"
HOME_NETS="10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10"

say() { printf '%s\n' "$*"; }
step() { printf '\n> %s\n' "$*"; }
stop() { printf '\n%s\n' "$*" >&2; exit 1; }
wait_apt() { apt-get -o DPkg::Lock::Timeout=300 "$@"; }

check_system() {
  [ "$(id -u)" = 0 ] || stop "Please run this with sudo:  sudo bash install.sh"
  [ -r "$ROOT/etc/os-release" ] || stop "This does not look like a Linux server that EasyServer knows."
  # shellcheck disable=SC1091
  . "$ROOT/etc/os-release"
  case " ${ID:-} ${ID_LIKE:-} " in
    *" ubuntu "*) FAMILY=ubuntu CODENAME="${UBUNTU_CODENAME:-${VERSION_CODENAME:-}}" ;;
    *" debian "*) FAMILY=debian CODENAME="${DEBIAN_CODENAME:-${VERSION_CODENAME:-}}" ;;
    *) stop "EasyServer works on Ubuntu and Debian. This server has ${PRETTY_NAME:-something else}." ;;
  esac
  case "$(uname -m)" in x86_64|aarch64) ;; *) stop "EasyServer needs a 64-bit system. This one is $(uname -m)." ;; esac
  command -v systemctl >/dev/null || stop "EasyServer needs a normal server installation. This looks like a container or WSL without systemd."
  local mem disk
  mem=$(awk '/^MemTotal/ {print int($2/1024)}' /proc/meminfo)
  mkdir -p "$ROOT/opt"
  disk=$(df -Pm "$ROOT/opt" | awk 'NR==2 {print $4}')
  [ "$disk" -ge 3000 ] || stop "There is only $disk MB free on the system disk. EasyServer needs at least 3000 MB."
  [ "$mem" -ge 1800 ] || say "Note: this server has only $mem MB of memory. EasyServer runs, but heavy apps will not."
  say "${PRETTY_NAME:-Linux}, $mem MB memory, $((disk / 1024)) GB free. Good."
}

install_docker() {
  if command -v docker >/dev/null; then
    # Docker from snap can only see a few folders, so apps would not find their files.
    case "$(readlink -f "$(command -v docker)")" in */snap*) stop "Docker was installed with snap, and apps cannot reach your disks that way.
If you do not use it, remove it with:  sudo snap remove docker
Then run this installer again." ;; esac
    docker info >/dev/null 2>&1 || systemctl start docker || true
    docker info >/dev/null 2>&1 || stop "Docker is installed but does not run. Look at:  sudo systemctl status docker"
    if docker compose version >/dev/null 2>&1; then say "Docker is already here."; return; fi
    say "Docker is here, but a part is missing (compose). Adding it."
    wait_apt update -qq
    # The name depends on where Docker came from.
    wait_apt install -y -qq docker-compose-plugin >/dev/null 2>&1 || wait_apt install -y -qq docker-compose-v2 >/dev/null 2>&1 \
      || stop "The compose part of Docker could not be installed. See https://docs.docker.com/compose/install/linux/"
    return
  fi
  export DEBIAN_FRONTEND=noninteractive
  wait_apt update -qq
  wait_apt install -y -qq ca-certificates curl >/dev/null
  local base="https://download.docker.com/linux/$FAMILY"
  if [ -n "$CODENAME" ] && curl -fsSL -o /dev/null "$base/dists/$CODENAME/Release"; then
    install -m 0755 -d "$ROOT/etc/apt/keyrings"
    curl -fsSL "$base/gpg" -o "$ROOT/etc/apt/keyrings/docker.asc"
    chmod a+r "$ROOT/etc/apt/keyrings/docker.asc"
    mkdir -p "$ROOT/etc/apt/sources.list.d"
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] $base $CODENAME stable" > "$ROOT/etc/apt/sources.list.d/docker.list"
    wait_apt update -qq
    wait_apt install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin >/dev/null
  else
    say "Docker has no own package for this version yet. Using the one from ${FAMILY^}."
    wait_apt install -y -qq docker.io docker-compose-v2 >/dev/null 2>&1 || wait_apt install -y -qq docker.io docker-compose >/dev/null
  fi
  systemctl enable --now docker >/dev/null 2>&1
  docker compose version >/dev/null 2>&1 || stop "Docker was installed, but its compose part is missing on this system."
  say "Docker is installed."
}

# Ubuntu Server often leaves half of the disk unused. Tell the user, but change nothing.
unused_disk() {
  command -v vgs >/dev/null && command -v lvs >/dev/null || return 0
  local dev vg gb
  dev="$(findmnt -no SOURCE / 2>/dev/null)" || return 0
  vg="$(lvs --noheadings -o vg_name "$dev" 2>/dev/null | tr -d ' ')" || return 0
  [ -n "$vg" ] || return 0
  gb="$(vgs --noheadings --units g --nosuffix -o vg_free "$vg" 2>/dev/null | awk '{print int($1)}')"
  [ "${gb:-0}" -ge 5 ] || return 0
  printf '  Tip: %s GB of your disk is not used yet. To use all of it, run:\n\n    sudo lvextend -r -l +100%%FREE %s\n\n' "$gb" "$dev"
}

taken() { ss -Hltn "sport = :$1" 2>/dev/null | grep -q .; }
choose_port() {
  if [ -f "$DIR/.env" ]; then PORT=$(sed -n 's/^ES_PORT=//p' "$DIR/.env"); if [ -n "$PORT" ]; then return; fi; fi
  if [ -n "${EASYSERVER_PORT:-}" ]; then PORT="$EASYSERVER_PORT"; if taken "$PORT"; then stop "Port $PORT is already in use."; fi; return; fi
  for PORT in 8800 8801 8802 8803 8804 8805; do if ! taken "$PORT"; then return; fi; done
  stop "Ports 8800 to 8805 are all in use. Choose one yourself:  sudo EASYSERVER_PORT=9000 bash install.sh"
}

gpu_lines() {
  # Lend the server's own nvidia-smi to the agent, so no extra NVIDIA software is needed.
  if ! command -v nvidia-smi >/dev/null || ! nvidia-smi -L >/dev/null 2>&1; then return 0; fi
  local lib dev list=""
  lib="$(ldconfig -p | awk '/libnvidia-ml\.so\.1 .*(x86-64|AArch64)/ && !n++ {print $NF}')"
  [ -n "$lib" ] || return 0
  say "      - $(command -v nvidia-smi):/usr/local/bin/nvidia-smi:ro"
  say "      - $lib:/usr/lib/$(uname -m)-linux-gnu/libnvidia-ml.so.1:ro"
  for dev in /dev/nvidiactl /dev/nvidia-uvm /dev/nvidia[0-9]*; do if [ -c "$dev" ]; then list="$list
      - $dev"; fi; done
  if [ -n "$list" ]; then say "    devices:$list"; fi
}

write_files() {
  local from="$1"
  id easyserver >/dev/null 2>&1 || useradd --system --user-group --no-create-home --shell /usr/sbin/nologin easyserver
  EUSER=$(id -u easyserver) EGROUP=$(id -g easyserver)
  mkdir -p "$DIR/data" "$DIR/run" "$DIR/apps"
  chmod 700 "$DIR/apps"
  chown "$EUSER:$EGROUP" "$DIR/data"; chmod 700 "$DIR/data"
  chown "root:$EGROUP" "$DIR/run"; chmod 2750 "$DIR/run"

  rm -rf "${DIR:?}/app.new"; mkdir "$DIR/app.new"
  cp -r "$from/web" "$from/agent" "$from/engine" "$from/VERSION" "$from/SOURCE" "$from/get.sh" "$DIR/app.new/"
  chmod -R u=rwX,go=rX "$DIR/app.new"
  # Apps run as a user of their own, that cannot sign in and has no rights on the server. Whoever installs joins
  # its group, and can then open the media folder.
  id easyserver-apps >/dev/null 2>&1 || useradd --system --user-group --no-create-home --shell /usr/sbin/nologin easyserver-apps
  local owner group; owner="$(id -u easyserver-apps)" group="$(id -g easyserver-apps)"
  if [ -n "${SUDO_USER:-}" ] && [ "$SUDO_USER" != root ]; then usermod -aG easyserver-apps "$SUDO_USER" || true; fi
  # An update keeps the owner of the first installation. "sudo easyserver apps-user" changes it.
  local was; was="$(sed -n 's/^ *ES_UID: "\([0-9]*\)"$/\1/p' "$DIR/docker-compose.yml" 2>/dev/null || true)"
  if [ -n "$was" ]; then owner="$was"; group="$(sed -n 's/^ *ES_GID: "\([0-9]*\)"$/\1/p' "$DIR/docker-compose.yml")"; fi
  cat > "$DIR/compose.new" <<YAML
# Made by the EasyServer installer. Changes here are lost with the next update.
name: easyserver
services:
  web:
    image: $IMAGE
    container_name: easyserver
    command: ["node", "/app/server.js"]
    user: "$EUSER:$EGROUP"
    network_mode: host
    read_only: true
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    mem_limit: 256m
    restart: unless-stopped
    environment:
      ES_PORT: "$PORT"
      ES_VERSION: "$(cat "$from/VERSION")"
      CATALOG: /catalog/list.json
      ES_SOURCE: "$(cat "$from/SOURCE")"
    volumes:
      - ./app/web:/app:ro
      - ./app/engine/catalog:/catalog:ro
      - ./data:/data
      - ./run:/run/easyserver:ro
  engine:
    image: $ENGINE_IMAGE
    pull_policy: never
    container_name: easyserver-engine
    command: ["node", "/app/engine.js"]
    user: "0:$EGROUP"
    network_mode: host
    read_only: true
    cap_drop: [ALL]
    cap_add: [CHOWN, DAC_OVERRIDE, FOWNER, FSETID]
    security_opt: ["no-new-privileges:true"]
    mem_limit: 512m
    restart: unless-stopped
    environment:
      HOME: /tmp
      ES_PORT: "$PORT"
      ES_VERSION: "$(cat "$from/VERSION")"
      ES_UID: "$owner"
      ES_GID: "$group"
    tmpfs: [/tmp]
    volumes:
      - ./app/engine:/app:ro
      - ./run:/run/easyserver
      - $DIR/apps:$DIR/apps
      - /var/run/docker.sock:/var/run/docker.sock
      - /:/host:rslave
  agent:
    image: $IMAGE
    container_name: easyserver-agent
    command: ["node", "/app/agent.js"]
    user: "0:$EGROUP"
    network_mode: host
    pid: host
    read_only: true
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    mem_limit: 256m
    restart: unless-stopped
    volumes:
      - ./app/agent:/app:ro
      - ./run:/run/easyserver
      - /var/run/docker.sock:/var/run/docker.sock:ro
      - /:/host:ro,rslave
$(gpu_lines)
YAML
}

new_code() {
  # Letters and numbers that are hard to mix up. This is the only proof that the visitor owns the server.
  local c=""
  while [ "${#c}" -lt 8 ]; do c="$c$(head -c 64 /dev/urandom | LC_ALL=C tr -dc 'ABCDEFGHJKMNPQRSTUVWXYZ23456789')"; done
  (umask 077; printf '%s-%s\n' "${c:0:4}" "${c:4:4}" > "$DIR/data/setup-code")
  chown "$EUSER:$EGROUP" "$DIR/data/setup-code"
}

answers() {
  local i
  for i in $(seq 1 "${EASYSERVER_WAIT:-30}"); do
    if curl -fsS -m 3 "http://127.0.0.1:$PORT/api/hello" 2>/dev/null | grep -q '"app":"EasyServer"'; then return 0; fi
    sleep 1
  done
  return 1
}
start_it() { docker compose --project-directory "$DIR" up -d --force-recreate --remove-orphans >/dev/null 2>&1; }

switch_over() {
  # Keep the old version until the new one answers.
  rm -rf "${DIR:?}/app.old" "${DIR:?}/compose.old"
  if [ -d "$DIR/app" ]; then mv "$DIR/app" "$DIR/app.old"; fi
  if [ -f "$DIR/docker-compose.yml" ]; then mv "$DIR/docker-compose.yml" "$DIR/compose.old"; fi
  mv "$DIR/app.new" "$DIR/app"; mv "$DIR/compose.new" "$DIR/docker-compose.yml"
  if start_it && answers; then rm -rf "${DIR:?}/app.old" "${DIR:?}/compose.old"; printf 'ES_PORT=%s\n' "$PORT" > "$DIR/.env"; return; fi
  say "EasyServer did not start. This is what it says:"
  docker logs --tail 15 easyserver 2>&1 || true
  if [ -d "$DIR/app.old" ] && [ -f "$DIR/compose.old" ]; then
    rm -rf "${DIR:?}/app"; mv "$DIR/app.old" "$DIR/app"; mv "$DIR/compose.old" "$DIR/docker-compose.yml"
    if start_it && answers; then stop "The update did not work, so the earlier version is back."; fi
  fi
  stop "Try again, or ask for help with the lines above."
}

# The site cannot update itself. It leaves a note, and the server's own systemd starts the update.
update_button() {
  local units="$ROOT/etc/systemd/system"; mkdir -p "$units"
  cat > "$units/easyserver-update.path" <<UNIT
[Unit]
Description=Update button of EasyServer
[Path]
PathExists=$DIR/run/update-wanted
Unit=easyserver-update.service
[Install]
WantedBy=multi-user.target
UNIT
  cat > "$units/easyserver-update.service" <<UNIT
[Unit]
Description=Update EasyServer
After=docker.service network-online.target
[Service]
Type=oneshot
Environment=HOME=/root
ExecStart=$CMD update-from-site
UNIT
  cat > "$units/easyserver-restart.path" <<UNIT
[Unit]
Description=Restart button of EasyServer
[Path]
PathExists=$DIR/run/restart-wanted
Unit=easyserver-restart.service
[Install]
WantedBy=multi-user.target
UNIT
  cat > "$units/easyserver-restart.service" <<UNIT
[Unit]
Description=Restart the server for EasyServer
[Service]
Type=oneshot
ExecStart=$CMD restart-server
UNIT
  systemctl daemon-reload >/dev/null 2>&1 && systemctl enable --now easyserver-update.path easyserver-restart.path >/dev/null 2>&1 || say "Note: the Update button does not work here. Use:  sudo easyserver update"
}

open_firewall() {
  if ! command -v ufw >/dev/null || ! ufw status 2>/dev/null | grep -q '^Status: active'; then return 0; fi
  local n
  for n in $HOME_NETS; do ufw allow from "$n" to any port "$PORT" proto tcp comment EasyServer >/dev/null; done
  say "The firewall now lets your home network open port $PORT."
}

main() {
  local from; from="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  if [ ! -f "$from/web/server.js" ] || [ ! -f "$from/agent/agent.js" ] || [ ! -f "$from/engine/engine.js" ]; then stop "Some files are missing. Copy the whole easyserver folder to the server and try again."; fi
  say "EasyServer $(cat "$from/VERSION")"
  step "Checking this server"; check_system
  step "Docker"; install_docker
  step "EasyServer"
  command -v curl >/dev/null || { wait_apt update -qq; wait_apt install -y -qq curl >/dev/null; }
  choose_port
  ENGINE_IMAGE="easyserver-engine:$(cat "$from/VERSION")"
  docker pull -q "$IMAGE" >/dev/null || stop "The download failed. Check that the server has internet, then try again."
  docker build -q -t "$ENGINE_IMAGE" "$from/engine" >/dev/null || stop "One part could not be prepared. Check that the server has internet, then try again."
  write_files "$from"
  if [ ! -f "$DIR/data/auth.json" ] && [ ! -f "$DIR/data/setup-code" ]; then new_code; fi
  switch_over
  mkdir -p "$(dirname "$CMD")"; install -m 0755 "$from/easyserver" "$CMD"
  update_button
  open_firewall
  # Parts of earlier versions only take space now.
  docker image ls --format '{{.Repository}}:{{.Tag}}' easyserver-engine 2>/dev/null | grep -vxF "$ENGINE_IMAGE" | xargs -r docker rmi >/dev/null 2>&1 || true
  say "Running."

  local ip name; ip="$(hostname -I 2>/dev/null | awk '{print $1}')"; name="$(hostname -s 2>/dev/null | tr 'A-Z' 'a-z')"
  printf '\n==============================================\n'
  if [ -f "$DIR/run/locked" ]; then
    printf '  EasyServer is up to date.\n\n  It is locked. Open it through Tailscale, as before.\n'
  elif [ -f "$DIR/data/auth.json" ]; then
    printf '  EasyServer is up to date.\n\n  Open:  http://%s:%s\n' "${ip:-SERVER-IP}" "$PORT"
    if docker ps --format '{{.Names}}' | grep -qx easyserver-traefik; then printf '  Or at home:  http://%s.local\n' "$name"; fi
  else
    printf '  Done! Open this on your PC or phone:\n\n    http://%s:%s\n\n  Your code:  %s\n' "${ip:-SERVER-IP}" "$PORT" "$(cat "$DIR/data/setup-code")"
  fi
  printf '==============================================\n\n'
  unused_disk
}
main "$@"
