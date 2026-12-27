# EasyServer

Turn an old PC into a home server that is easy to use. See how it is doing, open your apps from any phone or PC, and add new ones from a list.

![The overview page](docs/jarvis.jpg)

**This is an early version.** It works, but few people have used it yet. Don't keep the only copy of important files on it.

## What it does
- Installs 25 popular apps for you, such as Jellyfin, Nextcloud, Immich, Home Assistant and Pi-hole
- Shows memory, disks, and which apps answer
- Lets you edit an app's Docker Compose file, with a check and a way back
- Copies your apps to another disk every night, and puts a copy back when something breaks
- Sends your phone a message when something is wrong
- Locks the server, so only your own devices can open it, with [Tailscale](https://tailscale.com)
- Shows the biggest films and who has watched them, so you can make room on the disk
- Updates itself and all apps when you press the button

## What you need
- A PC or server with **Ubuntu** or **Debian** (64-bit) and internet
- 2 GB of memory or more, and 3 GB of free space. Some apps need much more, and the list says how much

## Install
Type this on the server:

    wget -qO- https://github.com/Jondribondi/easyserver/releases/latest/download/get.sh | sudo bash

It adds Docker if that is missing. At the end you see an address and a code. Open the address on your PC or phone, type the code, and choose a password. Then open **Settings**, choose **Security**, and follow the steps.

You can [read the script](get.sh) before you run it.

**"sudo: command not found"?** That happens on Debian when you chose a root password during its installation. Type `su -` and the root password first, then the same command without the word `sudo`. Do the same with the other commands on this page.

## Updates
The site says when there is a new version, and what is new. It looks at GitHub twice a day, and sends nothing about your server. Press **Update** on the site, or run `sudo easyserver update`. If the new version does not start, the earlier one comes back by itself.

## Apps
![The app list](docs/apps.jpg)

Press **Add apps**, choose a ready set or single apps, and type your password. EasyServer downloads and starts them, picks free ports and makes the folders. **Manage** switches an app off, updates it or removes it. Removing keeps the app's files, unless you tick that they must go too.

**Complete media server** is a ready set of apps that work together. The first setup asks if you want it, and it is also under Add apps. You choose Jellyfin or Plex, and torrents or Usenet, and you can add the other one later: ask for a film or series in Seerr, Sonarr and Radarr find it through Prowlarr, qBittorrent or SABnzbd downloads it, Bazarr adds subtitles, and you watch it in Jellyfin or Plex. The checklist under **Settings, Media server** takes you from installing to the first film. EasyServer connects the apps for you and gives them all one password. What is left for you is choosing your search sources in Prowlarr, and an account at a Usenet provider if you want to use SABnzbd. Finished torrents keep sharing without using extra disk space. Already have some of these apps? Install the others, and open **Media server** under Settings, and connect them. An app with its own password is left alone. Only download what you are allowed to.

**A VPN for torrents.** Everybody in the same torrent can see your internet address. If you have an account at a VPN provider, the checklist puts qBittorrent behind it: paste the WireGuard file of the provider, or use a name and password (NordVPN, Proton VPN, Surfshark and a few others). qBittorrent then has no other way out, so when the VPN stops, it has no internet at all. This is done by [Gluetun](https://github.com/qdm12/gluetun). Only torrents go through the VPN. The other apps, and films that you watch, do not. EasyServer does not open a port at the VPN provider, so sharing can be slower.

**Edit setup** (under Manage) opens the Docker Compose file of an app. EasyServer checks it, shows what changes, and restarts only that app. If the app does not start, the earlier setup comes back by itself. The last 10 versions are kept.

**Security**, under Settings, connects the server to Tailscale, in a container of its own. **Lock** then closes the site and the apps from the list to everybody who does not come through Tailscale, except the apps you keep open at home. A small guard container does this with firewall rules, and the site checks its visitors itself as well. It does not close SSH, or things you installed outside EasyServer. Right after the server starts, apps can be open at home for a few seconds, until the guard is running. No way in? `sudo easyserver unlock`.

Each app has its own folder in `/opt/easyserver/apps`, with a normal Docker Compose file. Media goes in the `media` folder on the disk you chose.

## Settings
![The backup page](docs/backup.jpg)

**Backup** copies the setup and the files of each app to a disk you choose. Each app is off for a moment while its last changes are copied, so databases are complete. Every copy is a normal folder in `easyserver-backup`, and files that did not change are shared between copies. The media folder is not copied. After a crash, install EasyServer on a new system, connect the disk, choose it under Backup, and press Restore.

**Names** let you open `http://NAME.local` for the site and `http://pihole-NAME.local` for an app, where NAME is the name of your server. Nothing has to be set up in the router. Traefik listens on port 80 and passes you on. If another program already uses port 80, the names need the port behind them. The dash is there because Windows does not look up names such as `pihole.NAME.local`; Apple devices accept both. Names only work at home, not through Tailscale. There you use the number as before.

**Moving to another server:** install EasyServer on the new one, and run this on the old one:

    sudo easyserver move NAME@ADDRESS

It sends the apps, their files, their compose files and settings, and the settings and password of the site. At the end it offers to copy films and music too. Nothing is removed from the old server. `sudo easyserver export` puts the same in one file, and `sudo easyserver import FILE` puts it back. There are passwords in that file, so keep it safe.

**Phone alerts** use the free app [ntfy](https://ntfy.sh), through its public service or your own ntfy server. They warn about full or failing disks, low memory, heat, apps that stop, failed backups, wrong passwords and waiting updates. Once a day EasyServer asks the disks for their own health report (SMART).

**Now playing and downloads** works with Jellyfin, Plex, qBittorrent, Transmission and SABnzbd.

**Restart** restarts the whole server.

Under **Appearance** you choose Jarvis (the standard), Light, Dark, or Automatic, which follows your device. Each device remembers its own.

![The Light look](docs/light.jpg)

## If something goes wrong
    sudo easyserver status      is it running, and at which address
    sudo easyserver code        show the setup code
    sudo easyserver unlock      open a locked server to your home network again
    sudo easyserver update      get the newest version
    sudo easyserver password    forgot the password? get a code for a new one
    sudo easyserver restart     restart the site
    sudo easyserver logs        show the last messages
    sudo easyserver uninstall   remove EasyServer, keep your apps and files

## Safety
- The site refuses visitors from the internet. Don't open its port in your router.
- The password is not encrypted on your home network until Tailscale is set up, so use one that you don't use anywhere else.
- The website part has no rights on the server. A second part collects the numbers, and a third installs apps. Those two can reach Docker, which is powerful, so they open no network port, and only the site can reach them.
- Installing apps, removing them and editing their setup asks for your password. Whoever knows it can control the whole server.

Apps run as the user `easyserver-apps`, which cannot sign in and has no rights on the server, and they cannot give themselves more rights. Whoever installs EasyServer joins its group, to open the media folder (after signing in again). A few apps start as root inside their container and then step down, because their makers built them so; Home Assistant, ESPHome, Pi-hole, Immich, Nextcloud and Open WebUI keep a part that runs as root in there. Docker itself runs as root too. Servers from before 0.6.1 keep the old owner until you run `sudo easyserver apps-user`.

## Where things are
Everything is in `/opt/easyserver`. Your settings are in `/opt/easyserver/data`.

## Making a new version
Write what is new in `CHANGELOG.md`, change `VERSION`, and push a tag with the same number, such as `v0.5.1`. GitHub then tests it and makes the release.

## Tests
    node test/site.mjs
    node test/apps.mjs
    node test/vpn.mjs
    node test/move.mjs
    node test/settings.mjs backup
    node test/settings.mjs phone
    node test/settings.mjs signs
    bash test/installer.sh
    bash test/get.sh

## Licence
[MIT](LICENSE). The apps in the list belong to their own makers and have their own licences.
