# How the maps are built

Checked against Recoil 2026.11.13 and Beyond All Reason `6df5282` (December 2026). Paths below refer to those two
repositories unless they start with `src/`.

## Archive

```
mapinfo.lua                     name, light, water, texture list, start positions
maps/<name>_<version>.smf       heights, metal, grass, minimap, features, tile index
maps/<name>_<version>.smt       ground texture as 32x32 DXT1 tiles
maps/..._normals.dds            fine relief for the whole map
maps/..._specular.dds           shininess
maps/..._splats.dds             where each close-up texture shows
maps/detail_*.dds               close-up rock, gravel, soil and sand
```

All textures are computed from noise in `src/surface`. Trees, rocks and crystals are features that the game ships,
so the archive contains no models or scripts.

## Rules that are easy to get wrong

**Ground tiles.** The `.smf` maps each 32x32-elmo cell to a tile in the `.smt`. Compilers that replace a tile with a
"similar" one leave visible squares on the ground. `src/format/smf.ts` stores every tile and uses it once.

**Shininess.** Without `specularTex`, `SMFFragProg.glsl` adds `groundSpecularColor` everywhere, which shows as white
glare on slopes. Published maps ship a dark specular texture, and so does this generator.

**DDS files are upside down.** `CBitmap::Load` flips them while loading, so `src/format/dds.ts` writes the bottom row
first.

**Slopes.** `DegreesToMaxSlope` multiplies `maxslope` by 1.5. BAR's 27-degree tanks therefore climb 40.5 degrees, and
only steeper ground works as a cliff.

**Metal.** The game finds spots by grouping touching cells of the metal map
(`common/upgets/api_resource_spot_finder.lua`). `mapconfig/map_metal_layout.lua` is only read when the metal map is
empty.

**Start boxes.** The game reads them from the options `mapmetadata_startbox_override`, one arrangement, and
`mapmetadata_startboxes_set`, one per number of teams (`luarules/gadgets/include/startbox_utilities.lua`). BAR's
servers let players set the first one with `!bset`. For a skirmish, the lobby replaces both with the boxes on its own
small map (`libs/liblobby/lobby/interface_skirmish.lua` in BYAR-Chobby). Boxes use whole numbers from 0 to 200 along each
axis, so the website snaps to those. The game does not read `mapconfig/map_startboxes.lua`.
`mapinfo.lua` repeats them as `custom.startBoxes` for private servers ([private-server.md](private-server.md)).

**Grass.** The grass map in the `.smf` has one byte per 32 elmos: 0 for none, otherwise the size up to 254.

**Key case.** BAR widgets include `mapinfo.lua` and look up lower-case keys, so the file ends with the `lowerkeys`
function that published maps use.

## Hosting without a lobby

The engine hosts a game itself when it is started with a script that has `IsHost=1`, and joins one when it is started with
`spring://name@address` (`rts/System/SpringApp.cpp` in Recoil). `src/format/host-file.ts` writes that script.

- `HostIP` has to be `0.0.0.0`. The default, `localhost`, accepts nobody else.
- `GameType=rapid://byar:test` is what BAR's launcher downloads, so the file does not depend on the game version.
- A name that is not in the script joins as a spectator.

## Terrain

Measured on twelve published maps, 69 to 91 % of the surface is flatter than 15 degrees, 0.4 to 9 % is steeper than
54 degrees, and little lies between. `src/terrain` aims for the same split:

1. Smooth noise is made symmetric for all teams, then cut at a few levels. The cuts are the outlines of shores and
   plateaus.
2. The distance to each outline gives the height: flat on both sides, a cliff of about 66 degrees between them, or a
   slope of 17 degrees where a ramp crosses.
3. Craters and rock formations are added on open ground.
4. The result is searched for areas that tanks cannot reach. They get a ramp, or are merged with a neighbouring level
   when no ramp fits. Islands stay islands.

## Edits by hand

`src/edits.ts` describes everything a user can fix in place. Regenerating keeps it:

- Ground that was painted or loaded from a picture is a second height map with a weight per vertex. It is laid over the
  generated heights, and the search for unreachable areas runs on the result.
- A metal spot or vent on unsuitable ground makes the generator try again with level ground there. On good ground the
  terrain stays as it was.
- A start position clears the ground around it, as generated ones do. On a plateau the ground there keeps its level, and
  the base counts as out of reach until a ramp connects it.
- A start box decides where the generated positions of its team go.
- Generated start positions that end up on unusable ground move to the nearest good place in their start box.

A fault that follows from an edit, such as an extractor on a slope the user drew, is a warning. The same fault without
edits stops the map from being saved.

## Resources

Each start position has three metal spots within 340 elmos, and the next ones are at least 780 elmos away. Every spot
is worth 7.8, close to the 7 to 9 of most published maps. Generated spots outside naval maps are always reachable by
tank from every start position.
