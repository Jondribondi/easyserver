# What is new

The lines of the newest version are shown on the site before an update, so write them for people who use EasyServer.

## 0.6.1

- New: a complete media server. The first setup asks if you want it. Choose Jellyfin or Plex, and torrents or Usenet. Seerr, Sonarr, Radarr, Prowlarr and Bazarr come with it, and all are connected for you, with one password
- A checklist for the media server, under Settings: from installing to the first film, with Jellyfin or Plex. You can add Usenet or the other player there later
- Torrents behind a VPN: if the VPN stops, qBittorrent has no internet, so your own address is never shown
- Picture quality: choose 720p, 1080p or 4K, with a limit on how big a film may be
- Disk space: see the biggest films and series, who has watched them, and delete what can go
- Update all apps with one button
- A short list on the front page shows what is left to do: lock the server, backup and phone alerts
- Names at home: open http://NAME.local and apps such as http://pihole-NAME.local, without a number and port. NAME is the name of your server. It uses port 80 when that is free, and you can switch it off under Settings
- Move everything to another server with `sudo easyserver move`, or keep it in one file with `sudo easyserver export`
- Safer: apps on new servers run as a user without rights. On a server that you have already, run `sudo easyserver apps-user`
- The install command also works on a new Debian server
- Pi-hole comes back by itself after the server was off
- Apps find the internet again after a restart, also when the router is slow to answer. Before, Prowlarr could say "Unable to connect to indexer"
- Jarvis is the standard look now. You choose another one under Settings, Appearance
- Setup knows the time zone of the server on Debian

## 0.6.0

- Settings has its own page, with Appearance and Security in it
- Backup: copies every app to another disk each night, and puts a copy back
- Phone alerts about full or failing disks, low memory, heat, broken apps, failed backups and wrong passwords
- See who is watching and what is downloading
- Restart the server from the site

## 0.5.0

- Update EasyServer with a button on the site
- Install it with one command
- Choose a look: Automatic, Light, Dark or Jarvis

## 0.4.0

- Secure this server: connect it to Tailscale, and lock it for everybody else

## 0.3.0

- Edit the setup file of an app, with a check and a way back

## 0.2.0

- Install 25 apps from a list

## 0.1.0

- First version: setup page, overview and links
