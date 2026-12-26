#!/bin/sh
# Closes ports to everybody who does not come through Tailscale. Runs in its own small container.
# /run/easyserver/locked says which: one "tcp 8096" or "udp 53" on each line, "site 8800" for EasyServer.
# No such file means that nothing is closed. When this container stops, closed ports stay closed.
LIST=/run/easyserver/locked
ACK=/guard/applied
rules() { # $1 = 4 or 6
  echo '*raw'; echo ':EASYSERVER - [0:0]'
  # This server itself, Tailscale, and the apps among each other.
  for i in lo tailscale0 docker0 br-+; do echo "-A EASYSERVER -i $i -j RETURN"; done
  while read -r kind port; do
    case "$port" in ''|*[!0-9]*) continue ;; esac
    case "$kind" in
      tcp|udp) echo "-A EASYSERVER -p $kind --dport $port -j DROP" ;;
      # The site answers with an explanation, but nobody at home may pretend to have a Tailscale address.
      site) if [ "$1" = 4 ]; then echo "-A EASYSERVER -p tcp -s 100.64.0.0/10 --dport $port -j DROP"; else echo "-A EASYSERVER -p tcp --dport $port -j DROP"; fi ;;
    esac
  done < "$2"
  echo COMMIT
}
v6() { grep -q . /proc/net/if_inet6 2>/dev/null; } # not "-s": files in /proc always look empty
hook() { "$1" -w 5 -t raw -C PREROUTING -j EASYSERVER 2>/dev/null || "$1" -w 5 -t raw -I PREROUTING -j EASYSERVER; }
close_ports() {
  rules 4 "$1" | iptables-nft-restore -w 5 --noflush && hook iptables-nft || return 1
  if v6; then rules 6 "$1" | ip6tables-nft-restore -w 5 --noflush && hook ip6tables-nft || return 1; fi
}
open_ports() {
  for t in iptables-nft ip6tables-nft; do
    $t -w 5 -t raw -S EASYSERVER >/dev/null 2>&1 || continue
    while $t -w 5 -t raw -D PREROUTING -j EASYSERVER 2>/dev/null; do :; done
    $t -w 5 -t raw -F EASYSERVER; $t -w 5 -t raw -X EASYSERVER
  done
}
look() { iptables-nft -w 5 -t raw -S 2>/dev/null | grep EASYSERVER; v6 && ip6tables-nft -w 5 -t raw -S 2>/dev/null | grep EASYSERVER; return 0; }
trap 'exit 0' TERM INT
last=start; seen=; n=0
while :; do
  if [ -f "$LIST" ] && cp "$LIST" /tmp/list 2>/dev/null; then now=$(md5sum < /tmp/list | cut -d' ' -f1); else now=open; fi
  # Every ten seconds, make sure that nothing else removed the rules.
  if [ $((n % 10)) = 0 ] && [ "$now" != open ] && [ "$(look)" != "$seen" ]; then last=again; fi
  if [ "$now" != "$last" ]; then
    if [ "$now" = open ]; then open_ports; seen=; else close_ports /tmp/list && seen=$(look) || { echo "The ports could not be closed"; sleep 2; continue; }; fi
    last=$now; echo "$now" > "$ACK"; echo "Now: $now"
  fi
  n=$((n + 1)); sleep 1 & wait $!
done
