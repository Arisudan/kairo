# Third-Party Notices and Attribution

This project uses open-source Blender tools and assets during offline 3D character authoring. None of the Blender add-ons or Python scripts are bundled into or executed by the browser runtime; only exported `.glb` assets (meshes, deform skeletons, materials, and baked keyframe animation clips) are served in `public/models/`.

## 1. MPFB2 (MakeHuman Plugin For Blender 2)

- **Repository**: https://github.com/makehumancommunity/mpfb2
- **Version used**: `2.0.18` (Blender 4.2 Extension)
- **Source Code License**: GNU General Public License v3.0 (GPLv3), Copyright (C) 2001-2021 MakeHuman Team (www.makehumancommunity.org).
- **Bundled Assets License**: CC0 1.0 Universal (base mesh, proxies, targets, modifiers, rigs, poses, and textures).
- **Output Notice**: Per Section D of MPFB2's `LICENSE.md`, exported 3D models, renderings, and saved model files produced via MPFB2 are treated as user output with no restrictions imposed by the MakeHuman team.

## 2. Better Ragdoll

- **Repository**: https://github.com/Volko61/better-ragdoll
- **License**: GNU General Public License v3.0 (GPLv3).
- **Usage**: Used offline in Blender for XPBD ragdoll physics authoring and impact keyframe baking (`Player_ImpactFall`) kept locally in `blender/physics/ragdoll_tests/` (not committed to this repository).

## 3. Wiggle Bones

- **Repository**: https://github.com/Hans-xwh/wiggle-bones
- **License**: GNU General Public License v3.0 (GPLv3).
- **Usage**: Used offline in Blender for secondary bone motion (e.g., `DEF-HairTail`) baked into animation keyframes prior to GLB export.

## 4. Blender & Rigify

- **Software**: Blender 4.2.9 LTS (`rigify` built-in extension)
- **License**: GNU General Public License v2.0 or later (GPLv2+ / GPLv3).

The school bus and police car (`public/models/vehicles/schoolbus.glb`, `police.glb`) are original KAIRO work generated with Blender; they contain no third-party material.

The following models are used under [Creative Commons Attribution 4.0](https://creativecommons.org/licenses/by/4.0/), modified as noted in `ASSET_SOURCES_AND_LICENSES.md`:

- "Traffic Props" by Blender3D (https://sketchfab.com/3d-models/traffic-props-e551613ced47452c8bcbbb79311243db)
- "Gravel Rally tree pack (27 trees, 3 seasons)" by deni_spa (https://sketchfab.com/3d-models/gravel-rally-tree-pack-27-trees-3-seasons-65da19fc1a4449a988f8dbaf2513ae59)
- "SPY-HYPERSPORT" by Amvall (https://sketchfab.com/3d-models/spy-hypersport-158b48d550144451a59731720f63650a)

The sedan, taxi and van (`public/models/vehicles/sedan.glb`, `taxi.glb`, `van.glb`) are original KAIRO work generated with Blender; they contain no third-party material.

The airliner (`public/models/vehicles/airliner.glb`) is original KAIRO work generated with Blender; it contains no third-party material.

The district architecture kit (`public/models/district_architecture.glb`) is original KAIRO work generated with Blender; it contains no third-party material.

The passenger ferry (`public/models/vehicles/ferry.glb`) is original KAIRO work generated with Blender; it contains no third-party material.

## 5. Browser Runtime Dependencies

- **@dimforge/rapier3d-compat** (https://github.com/dimforge/rapier.js) — **Apache-2.0 License**. Used for real-time WASM rigid-body physics, character collision capsules, ground/slope raycasting, and articulated 11-body ragdoll simulation.
- **Three.js** (https://github.com/mrdoob/three.js) — **MIT License**. Used for WebGL rendering, `GLTFLoader`, `AnimationMixer`, and `SkeletonUtils`.

The outer districts (`src/game/world/Districts.ts`) add no third-party assets.

## Title menu backgrounds

`public/entry/menu-*.webp` are Blender Cycles renders of the project's own 3D world and add no third-party material.
