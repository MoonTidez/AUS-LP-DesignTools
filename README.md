# AUS-LP-DesignTools

Design tools for Launchpad, the student entrepreneurship organization at the
American University of Sharjah.

Everything runs in the browser. Nothing to install, nothing uploaded, no accounts.

**[Open the Design Tools →](https://moontidez.github.io/AUS-LP-DesignTools/)**

The home page links to every tool. Inside a tool, the tabs in the top bar switch
between tools and the Launchpad wordmark takes you back home.

---

## Heatmap (IGNITE)

`heatmap/` generates thermal-map backgrounds for IGNITE posters, screens and
socials, and exports them as PNG.

### Structures

Each structure is a different idea for where the heat sits:

| Structure | Idea |
|-----------|------|
| **Clouds**  | Billowing vapour masses spread across the frame — the IGNITE 2026 look. |
| **Stars**   | Long straight streaks that cross, with rounded corners where they meet — the IGNITE 2027 starbursts. Each streak thickens towards you and thins as it recedes, for a sense of depth. |
| **Ribbons** | Flowing bands of heat that swell thick and pinch thin. |
| **Orbits**  | Tilted orbital rings around a dark centre. |
| **Plumes**  | Rising exhaust plumes — liftoff from the pad. |

The picture is drawn as crisp shapes, then blurred with a real Gaussian blur
and gradient-mapped, so every edge is smooth at any size.

### Palettes

Four thermal gradient maps, usable with any structure. **Invert heat** flips any of them.

| Palette | Ramp |
|---------|------|
| **Ironbow**    | The classic thermal-camera ramp: black → violet → magenta → orange → white. |
| **Spectra**    | Black → red → orange → yellow → teal. Matches IGNITE 2027. |
| **Arctic**     | Black → blue → ice → orange → cream. Close to IGNITE 2026. |
| **Rainbow HC** | High-contrast full spectrum, black → blue → green → red → white. |

### Using it

1. Press **Randomize** (or `R`) until something catches your eye. Tick
   **Keep structure** or **Keep palette** to randomize within one.
2. **New seed** (`S`) keeps every setting and changes only the layout.
   The arrows (`←` `→`) step back and forward through what you've generated.
3. Fine-tune with the sliders:
   - **Shape**: elements, a per-structure shape control (billow, corner
     rounding, waviness, arc gaps or spread), scale, rotation and softness.
     Some structures also have warp (a gentle bend), and Clouds has detail.
   - **Heat**: coverage (how much of the frame is warm), contrast, heat bias
     (pushes colours towards the hot or cold end) and grain.
4. Choose **Print** or **Digital** under Export:
   - **Print**: pick a paper size (A0–A6, portrait or landscape) or enter a
     custom size in millimetres. The PNG is 300 dpi and carries that resolution
     in its metadata, so it places at the right size in InDesign or Illustrator.
   - **Digital**: enter the width and height in pixels.
5. **Export PNG**.

The preview always has the same aspect ratio as the export, and the picture is
resolution-independent: a 300 dpi A1 is the same design as the preview, just sharper.

**Copy link** gives a URL that reopens the exact design (structure, palette,
seed and every slider). Share it with the team or keep it to re-export later at
another size.

### Notes on large exports

Big prints are rendered in strips and encoded as they go, so they aren't limited
by the browser's canvas size. An A1 at 300 dpi (7016 × 9933 px, 70 MP) takes
a few seconds and comes out around 30–40 MB. Keep the tab open until the download starts.

---

## Running locally

Any static file server works, for example:

```bash
python3 -m http.server 8000
```

Then open <http://localhost:8000/>. Opening the files straight from disk
(`file://`) may stop the fonts loading in some browsers.

## Project layout

```
index.html            Home page
heatmap/index.html    Heatmap tool
lib/lp.css            Shared house style (tokens, controls)
lib/lp.js             Shared helpers: tool list, masthead, controls, download, licences
lib/heatmap.js        Heatmap engine: structures, palettes, WebGL renderer, export
lib/png.js            Streaming PNG encoder (300 dpi metadata, no canvas size limit)
lib/licences.js       Licence texts shown in each tool (generated from LICENSE, licenses/, notices)
fonts/                Geist and Geist Mono (official v1.9.2 release)
assets/logos/         Launchpad wordmarks and brandmarks
```

To add a tool, create its folder, add an entry to `LP.TOOLS` in `lib/lp.js`,
and it appears on the home page and in every tool's top bar.

## Licence

See [`LICENSE`](LICENSE) and [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md).
Geist and Geist Mono are used under the SIL Open Font License 1.1.
