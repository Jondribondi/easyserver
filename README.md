# EasyServer

Turn an old PC into a home server that is easy to use. See how it is doing, open your apps from any phone or PC, and add new ones from a list.

![The overview page](docs/light.jpg)

**This is an early version.** It works, but few people have used it yet. Don't keep the only copy of important files on it.

## What it does
- Installs 25 popular apps for you, such as Jellyfin, Nextcloud, Immich, Home Assistant and Pi-hole
- Shows memory, disks, and which apps answer
- Lets you edit an app's Docker Compose file, with a check and a way back
- Copies your apps to another disk every night, and puts a copy back when something breaks
- Sends your phone a message when something is wrong
- Locks the server, so only your own devices can open it, with [Tailscale](https://tailscale.com)
- Updates itself when you press the button

## What you need
- A PC or server with **Ubuntu** or **Debian** (64-bit) and internet
- 2 GB of memory or more, and 3 GB of free space. Some apps need much more, and the list says how much

## Install
Type this on the server:

    curl -fsSL https://github.com/Jondribondi/easyserver/releases/latest/download/get.sh | sudo bash

It adds Docker if that is missing. At the end you see an address and a code. Open the address on your PC or phone, type the code, and choose a password. Then open **Settings**, choose **Security**, and follow the steps.

You can [read the script](get.sh) before you run it. If `curl` is missing, run `sudo apt install curl` first.

## Updates
The site says when there is a new version, and what is new. It looks at GitHub twice a day, and sends nothing about your server. Press **Update** on the site, or run `sudo easyserver update`. If the new version does not start, the earlier one comes back by itself.

## Apps
![The app list](docs/apps.jpg)

Press **Add apps**, choose a ready set or single apps, and type your password. EasyServer downloads and starts them, picks free ports and makes the folders. **Manage** switches an app off, updates it or removes it. Removing keeps the app's files, unless you tick that they must go too.

**Edit setup** (under Manage) opens the Docker Compose file of an app. EasyServer checks it, shows what changes, and restarts only that app. If the app does not start, the earlier setup comes back by itself. The last 10 versions are kept.

**Security**, under Settings, connects the server to Tailscale, in a container of its own. **Lock** then closes the site and the apps from the list to everybody who does not come through Tailscale, except the apps you keep open at home. A small guard container does this with firewall rules, and the site checks its visitors itself as well. It does not close SSH, or things you installed outside EasyServer. Right after the server starts, apps can be open at home for a few seconds, until the guard is running. No way in? `sudo easyserver unlock`.

Each app has its own folder in `/opt/easyserver/apps`, with a normal Docker Compose file. Media goes in the `media` folder on the disk you chose.

## Settings
![The backup page](docs/backup.jpg)

**Backup** copies the setup and the files of each app to a disk you choose. Each app is off for a moment while its last changes are copied, so databases are complete. Every copy is a normal folder in `easyserver-backup`, and files that did not change are shared between copies. The media folder is not copied. After a crash, install EasyServer on a new system, connect the disk, choose it under Backup, and press Restore.

**Phone alerts** use the free app [ntfy](https://ntfy.sh), through its public service or your own ntfy server. They warn about full or failing disks, low memory, heat, apps that stop, failed backups, wrong passwords and waiting updates. Once a day EasyServer asks the disks for their own health report (SMART).

**Now playing and downloads** works with Jellyfin, Plex, qBittorrent, Transmission and SABnzbd.

**Restart** restarts the whole server.

Under **Appearance** you choose Light, Dark, Jarvis, or Automatic, which follows your device. Each device remembers its own.

![The Jarvis look](docs/jarvis.jpg)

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

## Where things are
Everything is in `/opt/easyserver`. Your settings are in `/opt/easyserver/data`.

## Making a new version
Write what is new in `CHANGELOG.md`, change `VERSION`, and push a tag with the same number, such as `v0.5.1`. GitHub then tests it and makes the release.

## Tests
    node test/site.mjs
    node test/apps.mjs
    node test/settings.mjs backup
    node test/settings.mjs phone
    node test/settings.mjs signs
    bash test/installer.sh
    bash test/get.sh

## Licence
[MIT](LICENSE). The apps in the list belong to their own makers and have their own licences.
