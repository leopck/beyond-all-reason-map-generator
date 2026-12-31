# BAR Map Generator

Generates maps for [Beyond All Reason](https://www.beyondallreason.info/) and saves them as a ready-to-play
`.sd7`. Everything runs in your browser; there is no server and no external map compiler.

![Generated temperate map in the game](docs/temperate.jpg)

| | |
|---|---|
| ![Desert canyons](docs/desert.jpg) | ![Alien islands](docs/alien.jpg) |
| ![Lunar craters](docs/lunar.jpg) | ![Volcanic canyons](docs/volcanic.jpg) |

## Use it

Needs [Node.js](https://nodejs.org/) 24 or newer.

```bash
npm install
npm run dev        # open the printed address
```

Choose a layout and biome, then **Download .sd7**. Put the file into the `maps` folder of your Beyond All
Reason data directory and restart the lobby.

With Docker:

```bash
docker build -t bar-map-generator .
docker run --rm -p 8100:8100 bar-map-generator   # http://localhost:8100
```

`npm run build` writes the site to `dist/`, which any static web server can host.

### Command line

```bash
npm run generate -- --seed 42 --layout canyons --biome desert --width 12 --length 16 --out ./maps
npm run generate -- --help
```

The command prints a report with the map's name, its metal spots and any problems.

## Settings

| Setting | Meaning |
|---|---|
| `layout` | `plains`, `mesas`, `canyons`, `lakes`, `islands` or `craters` |
| `biome` | `temperate`, `desert`, `arctic`, `volcanic`, `alien` or `lunar` |
| `width`, `length` | Map size, even numbers from 8 to 32 |
| `teams`, `playersPerTeam` | 2 or 4 teams of 1 to 8 players |
| `symmetry` | `rotate` or `mirror`; every team gets the same terrain and resources |
| `relief`, `plateaus`, `ramps`, `water` | 0 to 1; 0.5 keeps the layout's own value |
| `metal`, `ventsPerTeam` | Metal spots and geothermal vents |
| `minWind`, `maxWind`, `tidal` | Energy from wind and tidal generators |
| `trees`, `rocks`, `grass` | Scenery, 0 to 1 |

The same settings always give the same map. The map's name ends in six characters that change with every
setting, so the game never shows a cached older version.

## Start boxes

A map file cannot contain start boxes. Without any from the lobby, the game uses the west and east fifth of the
map, or the north and south fifth if the map is longer than wide. Two-team bases are placed to fit those strips.

Four-team maps have their bases in the corners and need boxes from the lobby. The website and the command line
both give you the value for the `mapmetadata_startboxes_set` game option.

## What is checked

Before a map is saved, its files are read back and checked with the game's own rules: the engine's slope formula
for vehicles, BAR's method for finding metal spots, dry and usable start positions with three metal spots each,
level ground under every extractor, and one ground tile per map cell. A map that fails is not saved.

`npm test` covers the file formats, all layouts and these checks. How maps are built and which engine and game
files the rules come from is described in [docs/map-format.md](docs/map-format.md).
