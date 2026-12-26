# KAIRO Coastal Street Kit Prototype

This is an original, procedural Blender asset prototype for KAIRO's coastal township. It is authored at **1 Blender unit = 1 metre** and uses KAIRO's cream, sandstone, terracotta, coastal teal, charcoal and tropical-green palette.

## Generate

Requires Blender 4.2+ with the glTF 2.0 exporter enabled:

```bash
blender -b --python blender/environment/coastal_street_kit.py -- --output /tmp/kairo_coastal_street_kit.glb
```

The script creates a 12 m road module with 2.4 m sidewalks (including a 1.5 m clear pedestrian path and a 0.9 m furnishing zone), kerbs, zebra crossing, stop lines, two streetlights, a bench, a palm planter and a two-storey market-shop facade. Review-only camera and light objects are excluded from the GLB export.

## Important scope

- Prototype only; it is not wired into the game runtime and does not replace current district GLBs.
- The 1 m scale convention matches the intended Phase 1 world contract, but integration remains gated on Phase 0 completion and Phase 1 scale validation.
- The sidewalk reserves a 1.5 m clear pedestrian path beside a 0.9 m furnishing zone. Verify the clear width again in the assembled scene after placement and collision checks.
- No Blender render, GLB export or runtime test is claimed by this commit. Run the command above in the project's Blender 4.2.9 environment and inspect the exported GLB before integration.
- All geometry and materials in this prototype are original procedural work; no third-party models or textures are bundled.
