# House Designer 3D

A browser-based house designer. Draw rooms in 2D, see the house in 3D, lay out the
electrical system and HVAC, run code checks, and export a construction-document
style blueprint set.

![Editor](docs/screenshot.png)

## Features

- **2D plan editor**: rectangle and polygon rooms, free walls, doors (single, double,
  sliding, garage), windows and cased openings. Grid and corner snapping, Shift for
  orthogonal lines, live dimensions, undo/redo and autosave.
- **Automatic walls**: walls come from the room outlines. Shared edges become
  interior partitions and outside edges become exterior walls, with door and window
  openings cut in.
- **3D view** (three.js): walls with openings, swung doors, glass, floors, stairs,
  fixtures, registers and ducts in the plenum. Multiple levels, a wall-height cutaway
  and orbit camera.
- **Electrical**: receptacles (duplex, GFCI, 240V), switches and 3-way switches,
  ceiling, recessed, sconce and fan lights, exhaust fans, smoke/CO alarms and the
  panel. The switch-leg tool sets which lights a switch controls. Circuits have
  editable breakers, a panel schedule, and a service load calculation (NEC 220.82).
  - *Auto-layout* places receptacles following the 12 ft wall rule, countertop
    spacing and GFCI locations, adds lights, switches at door latch sides, smoke
    alarms and the panel, then circuits everything (kitchen small-appliance,
    bath, laundry, AFCI bedrooms, 240V dedicated loads).
- **HVAC**: a load estimate for each room (area, envelope, glazing and internal
  gains), equipment tonnage and CFM. *Auto-design* places the air handler,
  condenser, thermostat, sized supply registers, a central return, and trunk and
  branch ducts sized by airflow.
- **Code checks**: egress windows, smoke alarms, GFCI/AFCI, receptacle spacing,
  lighting and switching, breaker loading, supply air, exhaust and more. Click an
  issue to jump to it.
- **Exports**
  - Blueprint set (ARCH D, ARCH C or Tabloid): cover sheet with 3D rendering, sheet
    index and area summary; floor plans with dimensions and room and door/window
    schedules; electrical plans with legend, circuit home runs, panel schedule and
    load calc; HVAC plans with room load and equipment schedules. Every sheet has a
    title block, scale, scale bar and north arrow. Download it as a **vector PDF**,
    print it, or save it as SVG or HTML.
  - **DXF** (AutoCAD R12, layered: `A-WALL`, `A-DOOR`, `E-POWR`, `M-DUCT`, …)
  - **GLB** 3D model, JPG rendering, and the JSON project file.

![Floor plan sheet](docs/sheet-floor-plan.png)

## Running

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # unit tests (geometry, walls, sample-house code compliance, exports)
npm run build    # production build in dist/
```

## Keyboard

`V` select · `R` room · `P` shape room · `W` wall · `D` door · `N` window · `O` outlet ·
`S` switch · `L` light · `K` switch leg · `M` measure · `F` fit · `Del` delete ·
`Ctrl+Z / Ctrl+Y` undo/redo · `Ctrl+S` save · `Esc` cancel · Space+drag or right-drag to pan.

## Note

The load calculations and code checks are design aids based on common IRC/NEC rules.
They don't replace ACCA Manual J/S/D, a licensed engineer's review, or your local
authority having jurisdiction. Get drawings reviewed and stamped as required before
you build.
