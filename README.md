<div align="center">

<img src="public/favicon.svg" width="72" alt="">

# BAR Map Generator

Make a map for [Beyond All Reason](https://www.beyondallreason.info/) in your browser and play it a minute later.

[![CI](https://github.com/leopck/beyond-all-reason-map-generator/actions/workflows/ci.yml/badge.svg)](https://github.com/leopck/beyond-all-reason-map-generator/actions/workflows/ci.yml)
[![Open the generator](https://img.shields.io/badge/open_the-generator-2f81f7)](https://leopck.github.io/beyond-all-reason-map-generator/)
[![License: MIT](https://img.shields.io/badge/license-MIT-2f81f7)](LICENSE)

**[Open the generator](https://leopck.github.io/beyond-all-reason-map-generator/)** ·
[Tutorial](#tutorial) ·
[Play with friends](#your-own-server) ·
[Make it yours](#make-it-yours) ·
[Settings](#what-each-setting-does) ·
[Command line](#command-line) ·
[How it works](#how-it-works)

<img src="docs/how-it-works.gif" width="800" alt="A map being built: noise, levels, ramps, resources, ground texture, trees">

</div>

- Six layouts and six biomes, for 2 or 4 teams of up to 8 players
- Place your own metal, vents and start positions, draw start boxes, sculpt the ground or upload a height map; the rest
  generates around it
- Every team gets the same terrain, metal and geothermal vents, unless you decide otherwise
- Each map is checked for reachable metal and usable bases before it is saved
- Play it with friends: run [your own server](#your-own-server) with one start and send them a link
- Runs entirely on your computer: no account, no upload, no server

## Maps in the game

Screenshots from Beyond All Reason. The settings below each one recreate the same map.

![Temperate mesas in the game](docs/temperate.jpg)
<p align="center"><sub>Mesas, temperate, 16 × 16, seed <code>11</code></sub></p>

| | |
|---|---|
| ![Desert canyons in the game](docs/desert.jpg)<br><sub>Canyons, desert, 12 × 16, seed `can`</sub> | ![Alien islands in the game](docs/alien.jpg)<br><sub>Islands, alien, 16 × 16, seed `isl`</sub> |
| ![Lunar craters in the game](docs/lunar.jpg)<br><sub>Craters, lunar, 16 × 12, seed `5`</sub> | ![Volcanic canyons in the game](docs/volcanic.jpg)<br><sub>Canyons, volcanic, 16 × 16, seed `vol`, mirrored</sub> |

## Tutorial

### 1. Make a map

![Choosing a layout and biome, moving a slider, randomizing and downloading](docs/website.gif)

1. Open the [generator](https://leopck.github.io/beyond-all-reason-map-generator/).
2. Choose a layout and a biome, or press **Randomize** until you see something you like. The preview follows every
   change.
3. Set the map size, the number of teams and the players per team.
   To change the map by hand, see [Make it yours](#make-it-yours).
4. Press **Download .sd7**. A 16 × 16 map takes about 10 seconds and 35 MB. A 32 × 32 map takes closer to a minute.

In the preview, large dots are start positions, white dots are metal and orange dots are geothermal vents.

### 2. Copy it into the maps folder

Move the `.sd7` as it is. Do not unpack it.

| Installation | Maps folder |
|---|---|
| Windows | `%LOCALAPPDATA%\Programs\Beyond-All-Reason\data\maps` |
| Linux AppImage | `~/.local/state/Beyond All Reason/maps` |
| Linux AppImage, older installs | `~/Documents/Beyond All Reason/maps` |
| Linux Flatpak | `~/.var/app/info.beyondallreason.bar/data/maps` |

On Windows, paste the path into the Explorer address bar. If you installed the game somewhere else, look for
`data\maps` inside that folder. Create `maps` if it does not exist yet.

From a terminal, for a map that kept the default name "Procedural":

```powershell
# Windows PowerShell
Move-Item "$HOME\Downloads\procedural_*.sd7" "$env:LOCALAPPDATA\Programs\Beyond-All-Reason\data\maps\"
```

```bash
# Linux AppImage
mv ~/Downloads/procedural_*.sd7 ~/.local/state/"Beyond All Reason"/maps/
```

<details>
<summary>Folders of the new lobby client (bar-lobby)</summary>

| System | Maps folder |
|---|---|
| Windows | `%APPDATA%\BeyondAllReason\data\maps` |
| Linux | `~/.local/state/BeyondAllReason/data/maps` |

</details>

### 3. Play it

1. Restart Beyond All Reason so that it finds the new file.
2. Start a skirmish and search the map list for the name you gave the map. Six characters follow the name, for
   example `Temperate udentu`.
3. With four teams or your own start boxes, set the boxes in the lobby as described in [Start boxes](#start-boxes).

### Multiplayer

BAR's official servers only offer published maps, so a map you made here will not be there. Run your own server instead.
Your friends open a link, double-click one file, and the normal game starts in your room. Your maps download by themselves.

### Your own server

You need a computer that your friends can reach over the internet: a rented Linux server, or a Windows PC at home that
stays on while you play. It needs a 64-bit Intel or AMD processor and 5 GB of free disk space. A running server used about
300 MB of memory.

#### 1. Start it

On Linux (Debian, Ubuntu or Fedora):

```bash
curl -fsSL https://leopck.github.io/beyond-all-reason-map-generator/bar-server.tar.gz | tar xz
./bar-server/start-server.sh
```

On Windows, download [bar-server.zip](https://leopck.github.io/beyond-all-reason-map-generator/bar-server.zip), extract it
and double-click `start-server.bat`. Keep the window open while you play.

It asks for your player name, installs everything and shows your links. On Linux it then runs in the background and
starts again with the computer. To see the links again, start it again.

<details>
<summary>With Docker on Linux</summary>

Write your player name instead of `YourName`:

```bash
mkdir bar-server && cd bar-server
curl -fsSLO https://raw.githubusercontent.com/leopck/beyond-all-reason-map-generator/main/server/compose.yaml
echo PLAYER_NAME=YourName > .env
docker compose up -d
docker compose logs -f
```

The first start downloads the game, which takes a few minutes. Then the last command shows your links; Ctrl+C leaves it
and the server keeps running. Settings, maps and the game are in the folder `data`.

To show the links again:

```bash
docker compose exec bar-server bar-server --links
```

Docker Desktop on Windows and macOS is not supported. Use `start-server.bat` on Windows.

</details>

#### 2. Open the ports

| Port | For |
|---|---|
| 8200 and 8201, TCP | The room and the map downloads |
| 8452, UDP | The game |

The server opens them in its own firewall, except with Docker, where you do that yourself. A rented server may have another firewall on the website of its provider. At
home, forward the ports to your PC in your router. Some internet providers do not allow that; then you need a rented
server. Your friends do not need to change anything.

#### 3. Invite your friends

Send them the join link that the server shows. It asks for their name and gives them one file to open. That file:

- installs Beyond All Reason if they do not have it
- adds a second shortcut, **BAR with friends**, which connects to your server; their normal game stays as it is
- starts the game, already logged in

You join with the same link. If you play in the same network as the server, use the second link that it shows.

#### 4. Play your maps

Open the upload link that the server shows and drop your `.sd7` files there. The room switches to a new map within two
minutes, sets the number of teams and uses the start boxes from the generator. **Play** on that page switches to another
map. BAR's own *Change Map* button only lists published maps.

In the room, press **Ready**, then **Start**. To play against the computer, press **Add AI**.

#### 5. Update it

The game updates itself, on the server and for the players. To get a newer version of the server itself, for example with
fixes from this page:

| Server | Update |
|---|---|
| Linux | `sudo /opt/bar-server/update-server.sh` |
| Windows | Double-click `C:\BAR-Server\update-server.bat` and close the window of the old server when it asks |
| Docker | `docker compose pull && docker compose up -d` in the folder with `compose.yaml` |

Your links, settings and maps stay. On Linux the update refuses while a game is running; with Docker, check that yourself.

#### Good to know

- Everyone with the join link can play, and change the room before a game. To lock everyone out, change `friends_key` in
  `settings.conf` in the folder `/opt/bar-server`, `C:\BAR-Server` or `data`, restart the server and send new links.
- Whoever joins with your player name has your rights, so only give the link to people you trust. Keep the upload link to
  yourself.
- To remove it from a PC, delete the shortcut and the folder `%LOCALAPPDATA%\BAR with friends`.

| What happens | Why |
|---|---|
| "Your friend's server does not answer" | The server is off, or port 8201 is closed |
| The game starts but stays offline | Port 8200 is closed, or the join link is an old one |
| The room works but the game does not connect | Port 8452 UDP is closed |

The server kit installs [SPADS](https://github.com/Yaribz/SPADS), the program behind BAR's own rooms.
[docs/private-server.md](docs/private-server.md) describes how the parts work together.

### Without a server

<details>
<summary>Host from the command line, if everyone is comfortable with that</summary>

The engine can host a game directly. Your start boxes are set up by the file you host with.

1. Under *Play with friends*, enter the player names, one team per line. The first player is the host. Names can have
   letters, digits and `_`.
2. Download the map and the host file. If you change the map later, download both again.
3. Send the `.sd7` to everyone. It belongs in the [maps folder](#2-copy-it-into-the-maps-folder) of every player.
4. Everyone starts Beyond All Reason once, so that it updates itself, and closes it again.
5. The host starts the game with the first command below, then the others join with the second. They put in their own
   name, exactly as in the host file, and the host's address.

```powershell
# Windows PowerShell: first these two lines, for the host and for everyone else
cd "$env:LOCALAPPDATA\Programs\Beyond-All-Reason\data"
$engine = (Get-ChildItem engine\*\spring.exe | Sort-Object LastWriteTime | Select-Object -Last 1).FullName

# The host
& $engine --isolation --write-dir "$PWD" "$HOME\Downloads\procedural_abc123_host.txt"

# Everyone else
& $engine --isolation --write-dir "$PWD" spring://Bob@192.168.1.20
```

```bash
# Linux AppImage: first these two lines, for the host and for everyone else
cd ~/.local/state/"Beyond All Reason"
engine=$(ls -td engine/*/spring | head -n 1)

# The host
"$engine" --isolation --write-dir "$PWD" ~/Downloads/procedural_abc123_host.txt

# Everyone else
"$engine" --isolation --write-dir "$PWD" spring://Bob@192.168.1.20
```

In the same network, the host's address is the IPv4 address that `ipconfig` (Windows) or `ip addr` (Linux) shows. Over the
internet, the host forwards UDP port 8452 in the router and gives out their public address. A VPN such as Tailscale or
ZeroTier works without changing the router; use the address it shows for the host. If a firewall asks, allow the game.

With more than two teams, the game deals out the start boxes at random.

This was tested with four players on Linux. Windows uses the same engine and options, but nobody has reported back yet;
[tell us](https://github.com/leopck/beyond-all-reason-map-generator/issues) how it went.

| What happens | Why |
|---|---|
| `Dependent archive "..." not found` | The map is missing in the maps folder, or it is a different version of it |
| You are a spectator and your name starts with `~` | Your name is not spelled as in the host file |
| The game does not connect and closes after 30 seconds | The host is not running yet, the address is wrong, or a firewall or router blocks UDP port 8452 |
| `client version ... mismatch` | Someone has a different engine version; start Beyond All Reason once so that it updates |

</details>

To get a map onto BAR's official servers, it has to go through their
[review](https://github.com/beyond-all-reason/maps-metadata/wiki/Adding-or-updating-a-created-map-in-the-game).

## Make it yours

![Placing metal and a vent, moving a start position, widening its start box, shaping the ground, then randomizing around it all](docs/editing.gif)

What you place or shape stays exactly where it is. Change a setting or press **Randomize** and everything else is
generated again around it, so you can start with your own ideas or adjust a map you already like.

### Metal and vents

Choose **Metal** or **Vent** above the map, then:

- click an empty place to add one
- click a generated one to keep it
- drag one of yours to move it, or click it to remove it

Yours have a blue ring. If one lands on a cliff, the generator makes level ground for it. **Keep all metal and vents**
makes everything on the map yours. Turn off **Add generated metal and vents around mine** if you want only what you
placed.

### Start positions and boxes

![Two start boxes drawn by hand, with a start position of their own](docs/start-boxes.jpg)

With **Start** you decide where the bases are:

- drag a start position to move it
- click an empty place to bring the nearest generated position there
- click a generated one to keep it, or one of yours to give it back to the generator

Each base gets level ground and three metal spots. On a plateau it stays up there and gets a ramp, and in water it gets an
island. **Players per team** sets how many positions there are.

With **Start box** you decide where each team may start:

- drag a box to move it, or its sides and corners to resize it
- drag anywhere else to draw a new box for the nearest team
- click one of yours to go back to the default

Generated start positions move into the new box; your own stay where they are. The game needs to be told about your boxes,
see [Start boxes](#start-boxes).

### Shaping the ground

| Tool | What it does |
|---|---|
| Raise, Lower | Moves the ground up or down for as long as you hold. Anything below 0 is under water. |
| Flatten | Levels the ground to the height where you start dragging |
| Smooth | Softens slopes and edges |
| Restore | Gives ground back to the generator |

**Same for every team** repeats each edit on the other sides of the map. Turn it off to edit one side only.
Ctrl+Z or **Undo** takes back one step.

### Your own height map

![A height map of the Mandelbrot set as a map in the game](docs/height-map.jpg)
<p align="center"><sub>A picture of the Mandelbrot set, uploaded as a height map and running in the game</sub></p>

Press **Upload** under *Height map* and choose a picture. Bright is high and dark is low.

- Set the heights of black and white below the button. Water is at 0, normal ground at about 50 and a plateau at about 180.
- A 16-bit grayscale PNG gives the smoothest ground. Pictures with 8 bits work too and are smoothed a little.
- The best size is 64 pixels per map size unit plus one, for example 1025 × 1025 for a 16 × 16 map. The map size then
  adjusts itself. Other sizes are stretched to fit.
- Transparent parts of a PNG are left to the generator.
- The terrain sliders do not change ground that comes from your picture. Start positions move if they end up on a cliff
  or in water.

**Download** saves the ground you see as a 16-bit PNG. Edit it in a painting program and upload it again; the heights are
in the file name, so they are restored too.

### Warnings and projects

If an edit causes a problem, such as an extractor on a slope or start boxes that overlap, the page marks the place in red and explains it. You can
still download the map.

Edits are lost when you close the page. **Save** under *Project* keeps the settings and edits in a file that **Open**
brings back. If you shaped the ground, a map built from that file gets a different ending in its name, because the file
rounds heights very slightly.

## What each setting does

Most sliders run from 0 to 1. At 0.5 you get the layout as designed. In the pictures below, only the named setting
changes.

### Layout

![The six layouts with the same seed](docs/layouts.jpg)

| Layout | What to expect |
|---|---|
| Plains | Open ground with a few plateaus |
| Mesas | Two levels of high ground, one on top of the other |
| Canyons | High ground covers about half the map, with lanes between |
| Lakes | Land with water and plateaus; all bases are connected by land |
| Islands | Mostly sea, with metal on the sea floor; bases may be on separate islands |
| Craters | Flat ground with broken crater rings |

### Biome

![The six biomes on the same map](docs/biomes.jpg)

The biome sets the colors, light, rocks and gravity. Trees grow in temperate and arctic maps, grass in temperate and
alien ones, and crystals in volcanic, alien and lunar ones.

### Height of cliffs (`relief`)

![Relief at 0, 0.5 and 1](docs/knob-relief.jpg)

Makes plateaus, crater walls and rocks 0.6 to 1.5 times as high. Taller cliffs need longer ramps, so high values leave
less flat space on top.

### Amount of high ground (`plateaus`)

![Plateaus at 0, 0.5 and 1](docs/knob-plateaus.jpg)

Covers 0.3 to 1.4 times the usual area with plateaus. It also changes how many crater rings and rock formations there
are. Use low values for open tank battles and high values for chokepoints.

### Number of ramps (`ramps`)

![Ramps, shown in orange, at 0, 0.5 and 1](docs/knob-ramps.jpg)

Sets how close together ramps (orange) may be. Fewer ramps make high ground easier to hold. Even at 0, the generator
adds the ramps that tanks need to reach each large area.

### Amount of water (`water`)

![Water at 0, 0.5 and 1](docs/knob-water.jpg)

Covers 0.35 to 1.3 times the usual area with water. It only affects lakes and islands; the other layouts are dry.

### Metal spots (`metal`)

![Metal spots, shown in white, at 0, 0.5 and 1](docs/knob-metal.jpg)

Places 0.5 to 1.9 times the usual number of spots. The 12 × 12 map above has 24, 46 and 88. Every player always has
three spots near the start position, and each spot is worth the same.

### All settings

| On the website | Command line | Values | Effect |
|---|---|---|---|
| Name | `name` | text | Shown in the map list, followed by six characters that depend on the settings |
| Seed | `seed` | text | The starting point for everything random; change it for a different map of the same kind |
| Layout | `layout` | `plains` `mesas` `canyons` `lakes` `islands` `craters` | See [Layout](#layout) |
| Biome | `biome` | `temperate` `desert` `arctic` `volcanic` `alien` `lunar` | See [Biome](#biome) |
| Width, Length | `width` `length` | even, 8 to 32 | Map size as the game shows it |
| Teams | `teams` | 2 or 4 | Two teams start on opposite edges, four in the corners |
| Players per team | `playersPerTeam` | 1 to 8 | Number of start positions |
| Symmetry | `symmetry` | `rotate` `mirror` | Whether the other side is turned or reflected; four rotated teams need a square map |
| Height of cliffs | `relief` | 0 to 1 | See [above](#height-of-cliffs-relief) |
| Amount of high ground | `plateaus` | 0 to 1 | See [above](#amount-of-high-ground-plateaus) |
| Number of ramps | `ramps` | 0 to 1 | See [above](#number-of-ramps-ramps) |
| Amount of water | `water` | 0 to 1 | See [above](#amount-of-water-water) |
| Metal spots | `metal` | 0 to 1 | See [above](#metal-spots-metal) |
| Geothermal vents per team | `ventsPerTeam` | 0 to 8 | Crowded maps may get fewer |
| Lowest wind, Highest wind | `minWind` `maxWind` | 0 to 25 | Energy range of wind turbines |
| Tidal strength | `tidal` | 0 to 30 | Energy of tidal generators; only used on lakes and islands |
| Trees | `trees` | 0 to 1 | Forest density in temperate and arctic maps; 0 for none |
| Rocks | `rocks` | 0 to 1 | Loose rocks and crystals; 0 for none |
| Grass | `grass` | 0 to 1 | Grass cover in temperate and alien maps; 0 for none |

The same settings always give the same map, so you can share a map by sharing its settings. If you edited it by hand,
share the project file.

### Start boxes

Map files cannot contain start boxes. Two-team maps are made for the game's default boxes: the west and east edges, or
the north and south edges if the map is longer than wide. If you did not draw your own, there is nothing to set up.

Four-team maps and boxes that you drew have to be set for each game:

- On [your own server](#your-own-server) and in a [host file](#without-a-server), they are set already.
- In a skirmish, drag the boxes on the lobby's small map until they match the ones in the generator. For four teams with
  the default boxes, choose **4 Corners** with 26 percent.
- On another server, press **Copy start box command** in the generator and paste the text into the battle chat. It sets the
  `mapmetadata_startbox_override` option, which skirmishes ignore. The command line prints the value as `startBoxes`.

## Command line

You need [Node.js](https://nodejs.org/) 24 or newer.

```bash
git clone --depth 1 https://github.com/leopck/beyond-all-reason-map-generator.git
cd beyond-all-reason-map-generator
npm install
npm run generate -- --name Desert --seed can --layout canyons --biome desert --width 12 --length 16 --out ./maps
```

Settings that you leave out keep their defaults. `npm run generate -- --help` lists them.

Projects from the website and height maps work here too:

```bash
npm run generate -- --project my_map.barmap.json --out ./maps
npm run generate -- --heightMap terrain.png --lowest=-80 --highest 300 --biome volcanic --out ./maps
```

This makes ten maps at once:

```bash
for seed in $(seq 10); do npm run generate -- --seed "$seed" --layout mesas --out ./maps; done
```

## Run the website yourself

```bash
npm install
npm run dev
```

Or with Docker, on http://localhost:8100:

```bash
docker build -t bar-map-generator .
docker run --rm -p 8100:8100 bar-map-generator
```

`npm run build` writes the site to `dist/`, which any static web server can host.

## How it works

1. **Noise.** Smooth random noise is made symmetric, so every team sees the same land.
2. **Levels.** The noise is cut at a few heights. The cuts become shorelines and cliffs, and the land between them stays
   flat enough to build on.
3. **Ramps.** Using the engine's slope limit for tanks, the generator finds areas they cannot reach and adds ramps
   until every large area is connected. Islands stay islands.
4. **Resources.** Each player gets three metal spots near the start. The rest are spread over level ground.
5. **Ground.** Rock, gravel, soil and sand are painted according to height and slope.
6. **Scenery.** Trees and rocks are models that ship with the game, so the file needs no extra assets.
7. **Checks.** The finished files are read back and tested against the game's own rules for slopes, metal and building
   space. A map that fails is not saved.

[docs/map-format.md](docs/map-format.md) describes the file format and names the engine and game files that the rules
come from.

## Contributing

Bug reports are welcome as [issues](https://github.com/leopck/beyond-all-reason-map-generator/issues). Please include
the settings or the map name with its six characters.

```bash
npm run check    # types
npm test         # file formats, all layouts and the map checks
```

## License

[MIT](LICENSE). Maps are packed with [7-Zip](https://www.7-zip.org/) through
[7z-wasm](https://github.com/use-strict/7z-wasm), which has its
[own license](https://github.com/use-strict/7z-wasm/blob/master/License.txt).

Beyond All Reason and its models belong to the [Beyond All Reason team](https://github.com/beyond-all-reason); this
project is not affiliated with them.
