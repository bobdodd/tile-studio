# Tile Studio

A small local desktop app (Electron) for working with the accessible SVG map
tiles: **inspect** the tile inventory, **generate** tiles through the existing
Python pipeline, and **publish** them to the server — without hand-running CLI
scripts.

It wraps the existing generator rather than replacing it: generation runs
`tile-generation/build-toronto-tiles.py` through the project's `venv`, and
publishing is `rsync` over SSH.

## Run it

```bash
cd tile-studio
npm install      # one-time: pulls in Electron
npm start
```

Requirements (already present in this project):
- Node.js (tested on v20).
- The project `venv/` with `osmium`, `shapely`, `pyproj` installed
  (Tile Studio drives the generator via `../venv/bin/python`, **not** system
  Python).
- `rsync` and `ssh` on the PATH (for publishing).

## Panes

- **Tiles** — reads `tile-index.json` and the tiles directory, and flags each
  tile as *current*, *stale* (generated before the most recent change to the
  generator code), or *missing*.
- **Generate** — runs the generator and streams its output. Region- and
  per-tile selection arrive in Phase 2, once the generator grows a CLI.
- **Publish** — `rsync`s `tiles/` and `tile-index.json` to the configured host.
  **Always dry-run first.**
- **Settings** — the SSH connection, shared across all regions. Saved to
  `config.json`.

The **region picker** in the header switches every pane between regions.

## Regions

Regions are the single source of truth for *geography*, defined in
`../regions.json` (one level up, shared with the generator). Each region is an
independent tile set:

```json
{
  "id": "toronto",
  "label": "Toronto",
  "localDir": "tile-generation/toronto-svg-tiles",
  "remotePath": "/srv/tiles/toronto/",
  "baseUrl": "https://tiles.a11ybob.com/toronto/",
  "bounds": { "north": 43.70, "south": 43.63, "east": -79.26, "west": -79.40 },
  "center": { "lat": 43.655, "lng": -79.375 },
  "defaultZoom": 17,
  "tileSize": 0.01
}
```

**To add a city (e.g. for a conference):** add an entry to `regions.json` with
its `bounds`, a `localDir`, and a `remotePath` of `/srv/tiles/<id>/` (Caddy
already serves `tiles.a11ybob.com/<id>/` from `/srv/tiles`). Generate its tiles,
then publish. A region can be *defined* before its tiles exist — it simply shows
as "not generated yet" until you build it.

> Region-driven **generation** (the generator reading `bounds` from
> `regions.json` instead of its hard-coded Toronto bounds) lands in Phase 2.
> Until then, Generate builds Toronto regardless of the selected region.

## SSH configuration

`config.json` (git-ignored) holds just the SSH connection, shared by all
regions. Copy the example and fill it in:

```bash
cp config.example.json config.json
```

| Key | Meaning |
|-----|---------|
| `host` | VPS address (the OVH VPS serving a11ybob.com) |
| `user` | SSH user (key-only; no root) |
| `port` | SSH port |
| `sshKey` | path to the private key (`~` is expanded) |

## Roadmap

- **Phase 1 (this):** wrap the existing pipeline — inventory, generate, publish.
- **Phase 2:** a shared taxonomy manifest (single source of truth for OSM →
  class → UI label) driving the generator; fix the `class_` → `class-`
  attribute bug; add region/tile-selective generation.
- **Phase 3:** regenerate and publish the full tile set through this app.
- **Phase 4:** the web app reads the same manifest for filters and the rotor.
