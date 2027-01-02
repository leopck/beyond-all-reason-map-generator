# How the private server works

`server/` is a kit that turns a Linux or Windows computer into a server for Beyond All Reason. Players use the normal game.
Checked with SPADS 0.13.58, Recoil 2026.09.03 and BAR's launcher 1.2988 (January 2027).

| Part | What it does |
|---|---|
| `start-server.sh`, `start-server.bat` | Install Perl and its modules, open the firewall, start `bar-server.pl` |
| `update-server.sh`, `update-server.bat` | Download the newest kit and run its start script, which replaces the old files |
| `Dockerfile`, `docker-entrypoint.sh`, `compose.yaml` | The same server as the image `ghcr.io/leopck/bar-server` |
| `bar-server.pl` | Installs SPADS, shows the links, starts SPADS again if it stops |
| `lib/BarServer/Downloads.pm` | Web server on port 8201: launcher settings, maps, page for the owner |
| `plugins/FriendsOnly.pm` | SPADS plugin: asks for the key from the join link, skips votes before a game |
| `plugins/GeneratedMaps.pm` | SPADS plugin: start boxes, and switching to the map that the owner chose |
| `src/join.ts`, `src/format/join-file.ts` | The join page and the setup files that it creates |

[SPADS](https://github.com/Yaribz/SPADS) does the rest. Its LanServer plugin is the lobby server on port 8200, and it starts
the engine's `spring-dedicated` on port 8452 for each game. It is installed by its own installer, which downloads it over
plain HTTP from planetspads.free.fr, and updates itself.

## Updates

SPADS looks for new versions of itself, the engine and the game while it runs. Everything else comes from `server/` in this
repository:

- `update-server.sh` and `update-server.bat` download the kit that the website offers, which is made from `main`. Then they
  run the new start script. If the download fails, the old server keeps running.
- The Docker image only has Perl and the kit. `bar-server.pl --data /data` keeps everything else in the data folder, so a new
  image replaces the program and nothing else. The container uses the network of the host, because the lobby tells players
  in the same network the address of this computer.
- Both keep what SPADS's installer wrote on the first start (`write_answers` in `lib/BarServer/Spads.pm`). A change there
  only reaches new servers, unless `configure` applies it too.

## How players connect

1. The join page puts the address, the key and the player's name into a setup file. Nothing is sent to the website: the
   address and key are behind the `#` of the link.
2. The setup file creates a second data folder, **BAR with friends**. Engine, game and maps are links to the normal data
   folder. It writes the name and key where BAR's lobby keeps its login (`LuaMenu/Config/IGL_data.lua`).
   On Windows it first installs BAR if it is missing. BAR's installer 1.2988.0 often crashes when it runs silently, so the
   file starts it up to 20 times and then opens the normal installer window.
3. BAR's launcher starts with `--write-path` for that folder and reads `config.json` from it. The server creates that
   file from BAR's official one (`lib/BarServer/Launcher.pm`), so players and server use the same engine version. It names
   this server in `chobby_config.json` and in `PRD_HTTP_SEARCH_URL`, which the downloader asks for maps.
4. `/find` on port 8201 answers for the maps on this server and passes other names on to BAR's map service.

## What BAR expects from a room

- The lobby does not start a game unless every team has a start box. It only knows boxes for published maps, so the
  plugin reads them from `custom.startBoxes` in `mapinfo.lua`. Other maps get the usual sides or corners.
- *Start* and *Change Map* ask for a vote (`!cv start`). Before a game, the plugin lets every request pass.
- *Change Map* lists published maps only, hence the list on the owner's page.

## Security

- Keys are 20 random hexadecimal digits. The lobby protocol sends the friends key as an MD5 hash and the owner's page
  sends the upload key as it is, both without encryption. Someone who can read the network traffic could use them.
- On Linux the server runs as its own user without rights, and systemd keeps it to `/opt/bar-server`. In the Docker
  container it also runs as such a user.
- Maps contain scripts that the game runs in a sandbox, like every BAR map. Only add maps that you trust.

## Trying it out

`node test/check-server.ts <settings.conf> <map.sd7> <map name>` goes through what players do on a running server. The
workflow `.github/workflows/server.yml` does that on fresh Ubuntu and Windows machines and with Docker, whenever the server
changes. It also updates each server and checks with `test/check-update.sh` that settings and maps are still there. On
`main` it then publishes the Docker image.
