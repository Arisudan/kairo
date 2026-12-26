"""KAIRO Coastal Street Kit — procedural Blender 4.2+ prototype.

Run:
  blender -b --python blender/environment/coastal_street_kit.py -- --output /tmp/kairo_coastal_street_kit.glb

All dimensions are authored in metres (1 Blender unit = 1 metre).
This is a standalone prototype asset generator; it does not replace existing
world assets or integrate into the runtime until the scale phase is validated.
"""
from __future__ import annotations

import argparse
import os
import sys
from math import cos, pi, sin

import bpy
from mathutils import Vector

COLLECTION_NAME = "KAIRO_Coastal_Street_Kit"

PALETTE = {
    "asphalt": (0.105, 0.115, 0.125, 1.0),
    "asphalt_edge": (0.18, 0.19, 0.20, 1.0),
    "concrete": (0.68, 0.65, 0.59, 1.0),
    "kerb": (0.78, 0.75, 0.68, 1.0),
    "crosswalk": (0.94, 0.91, 0.83, 1.0),
    "cream": (0.82, 0.76, 0.65, 1.0),
    "teal": (0.12, 0.31, 0.36, 1.0),
    "terracotta": (0.55, 0.19, 0.13, 1.0),
    "dark_metal": (0.075, 0.09, 0.10, 1.0),
    "wood": (0.34, 0.20, 0.11, 1.0),
    "leaf": (0.12, 0.29, 0.12, 1.0),
    "leaf_light": (0.25, 0.42, 0.17, 1.0),
    "soil": (0.16, 0.105, 0.06, 1.0),
    "glass": (0.12, 0.28, 0.31, 1.0),
    "warm_light": (1.0, 0.66, 0.30, 1.0),
}

MATERIALS = {}


def material(name: str):
    if name in MATERIALS:
        return MATERIALS[name]
    rgba = PALETTE[name]
    mat = bpy.data.materials.new(f"MAT_KAIRO_{name}")
    mat.diffuse_color = rgba
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = rgba
    bsdf.inputs["Roughness"].default_value = 0.78 if name not in {"glass", "warm_light"} else 0.28
    if name == "glass":
        bsdf.inputs["Metallic"].default_value = 0.12
    if name == "warm_light":
        bsdf.inputs["Emission Color"].default_value = rgba
        bsdf.inputs["Emission Strength"].default_value = 1.8
    MATERIALS[name] = mat
    return mat


def move_to_kit(obj, collection):
    for col in list(obj.users_collection):
        col.objects.unlink(obj)
    collection.objects.link(obj)
    return obj


def finish(obj, name, mat_name, collection, bevel=0.0):
    obj.name = name
    obj.data.materials.append(material(mat_name))
    move_to_kit(obj, collection)
    if bevel > 0:
        mod = obj.modifiers.new("Soft_Edge_Bevel", "BEVEL")
        mod.width = bevel
        mod.segments = 2
        obj.modifiers.new("Weighted_Corner_Normals", "WEIGHTED_NORMAL")
    return obj


def cube(name, location, dimensions, mat_name, collection, bevel=0.0):
    bpy.ops.mesh.primitive_cube_add(size=1, location=location)
    obj = bpy.context.object
    obj.dimensions = dimensions
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    return finish(obj, name, mat_name, collection, bevel)


def cylinder(name, location, radius, depth, mat_name, collection, vertices=16, radius_top=None):
    if radius_top is None:
        bpy.ops.mesh.primitive_cylinder_add(vertices=vertices, radius=radius, depth=depth, location=location)
    else:
        bpy.ops.mesh.primitive_cone_add(vertices=vertices, radius1=radius, radius2=radius_top, depth=depth, location=location)
    return finish(bpy.context.object, name, mat_name, collection, 0.015)


def sphere(name, location, scale, mat_name, collection):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=12, ring_count=8, radius=1, location=location)
    obj = bpy.context.object
    obj.scale = scale
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    return finish(obj, name, mat_name, collection)


def make_road_module(collection):
    # 12 m long x 9.8 m wide: 5 m carriageway + 2.4 m sidewalks each side.
    # Keep a 1.5 m pedestrian clear path beside a 0.9 m furniture zone.
    cube("ENV_Road_Asphalt_12x5", (0, 0, 0.02), (12, 5.0, 0.12), "asphalt", collection, 0.035)
    for side in (-1, 1):
        y = side * 3.70
        cube(f"ENV_Sidewalk_{side}_12x1p5", (0, y, 0.12), (12, 2.4, 0.24), "concrete", collection, 0.04)
        cube(f"ENV_Kerb_{side}_12m", (0, side * 2.52, 0.18), (12, 0.16, 0.30), "kerb", collection, 0.025)
        # Simple tactile/edge strip at the building side of the clear path.
        cube(f"ENV_Sidewalk_Edge_{side}", (0, side * 4.82, 0.245), (12, 0.08, 0.025), "cream", collection, 0.008)
    # A centred zebra crossing, aligned across the carriageway.
    for index in range(7):
        x = -1.8 + index * 0.6
        cube(f"ENV_Crosswalk_Stripe_{index + 1}", (x, 0, 0.091), (0.34, 4.55, 0.018), "crosswalk", collection, 0.012)
    cube("ENV_Stop_Line_North", (0, 2.15, 0.095), (4.2, 0.10, 0.018), "crosswalk", collection, 0.008)
    cube("ENV_Stop_Line_South", (0, -2.15, 0.095), (4.2, 0.10, 0.018), "crosswalk", collection, 0.008)


def make_streetlight(collection, x, y, suffix):
    cylinder(f"PROP_Streetlight_Base_{suffix}", (x, y, 0.34), 0.19, 0.18, "dark_metal", collection)
    cylinder(f"PROP_Streetlight_Pole_{suffix}", (x, y, 2.95), 0.065, 5.1, "dark_metal", collection, vertices=12)
    # Short outreach arm and downward-facing warm lamp.
    cube(f"PROP_Streetlight_Arm_{suffix}", (x + 0.36, y, 5.32), (0.78, 0.075, 0.075), "dark_metal", collection, 0.025)
    cube(f"PROP_Streetlight_Luminaire_{suffix}", (x + 0.70, y, 5.20), (0.34, 0.22, 0.12), "warm_light", collection, 0.035)


def make_bench(collection, x, y, suffix):
    for i in range(4):
        cube(f"PROP_Bench_Slat_{suffix}_{i}", (x, y - 0.20 + i * 0.13, 0.56), (1.65, 0.105, 0.065), "wood", collection, 0.025)
    for leg_x in (x - 0.62, x + 0.62):
        cube(f"PROP_Bench_Leg_{suffix}_{leg_x:.2f}", (leg_x, y, 0.29), (0.09, 0.48, 0.52), "dark_metal", collection, 0.025)
    cube(f"PROP_Bench_Back_{suffix}", (x, y + 0.23, 0.88), (1.65, 0.08, 0.62), "wood", collection, 0.035)


def make_planter_and_palm(collection, x, y, suffix):
    cube(f"PROP_Planter_Base_{suffix}", (x, y, 0.42), (1.45, 1.0, 0.72), "cream", collection, 0.10)
    cube(f"PROP_Planter_Soil_{suffix}", (x, y, 0.80), (1.25, 0.80, 0.06), "soil", collection, 0.02)
    cylinder(f"PROP_Palm_Trunk_{suffix}", (x, y, 2.05), 0.13, 2.55, "wood", collection, vertices=10, radius_top=0.09)
    crown_z = 3.35
    for index in range(9):
        angle = index * (2 * pi / 9)
        length = 1.25 if index % 2 == 0 else 1.05
        start = Vector((x, y, crown_z))
        end = Vector((x + cos(angle) * length, y + sin(angle) * length, crown_z - 0.30))
        mid = (start + end) * 0.5
        direction = end - start
        bpy.ops.mesh.primitive_cone_add(vertices=7, radius1=0.11, radius2=0.015, depth=direction.length, location=mid)
        frond = bpy.context.object
        frond.rotation_mode = "QUATERNION"
        frond.rotation_quaternion = direction.to_track_quat("Z", "Y")
        finish(frond, f"PROP_Palm_Frond_{suffix}_{index + 1}", "leaf" if index % 2 else "leaf_light", collection)


def make_shopfront(collection):
    # Compact 4.8 m wide x 4.2 m high facade module, intended to sit behind the footpath.
    x, y = 0.0, 6.15
    cube("BLD_MarketShop_Plinth", (x, y, 0.24), (4.8, 0.32, 0.48), "kerb", collection, 0.04)
    cube("BLD_MarketShop_Wall", (x, y + 0.02, 2.45), (4.8, 0.32, 4.0), "cream", collection, 0.04)
    cube("BLD_MarketShop_Storefront_Glass", (x, y - 0.17, 1.65), (3.0, 0.035, 2.25), "glass", collection, 0.015)
    for dx in (-1.58, 1.58):
        cube(f"BLD_MarketShop_Frame_{dx}", (x + dx, y - 0.20, 1.65), (0.10, 0.08, 2.55), "terracotta", collection, 0.015)
    cube("BLD_MarketShop_Canopy", (x, y - 0.62, 2.90), (4.3, 1.0, 0.13), "teal", collection, 0.045)
    cube("BLD_MarketShop_SignBand", (x, y - 0.19, 3.65), (3.4, 0.08, 0.48), "terracotta", collection, 0.025)
    # Simple upper windows make this a two-storey coastal shop module.
    for dx in (-1.35, 1.35):
        cube(f"BLD_MarketShop_UpperWindow_{dx}", (x + dx, y - 0.18, 4.25), (0.95, 0.04, 0.82), "glass", collection, 0.025)
    cube("BLD_MarketShop_RoofSlab", (x, y + 0.02, 4.52), (5.0, 0.55, 0.18), "terracotta", collection, 0.035)


def create_scene(output_path: str):
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for data_collection in list(bpy.data.collections):
        if data_collection.name != "Collection":
            bpy.data.collections.remove(data_collection)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    collection = bpy.data.collections.new(COLLECTION_NAME)
    scene.collection.children.link(collection)

    make_road_module(collection)
    make_streetlight(collection, -4.6, 4.45, "A")
    make_streetlight(collection, 4.6, -4.45, "B")
    make_bench(collection, -2.5, 4.42, "A")
    make_planter_and_palm(collection, 2.7, 4.48, "A")
    make_shopfront(collection)

    # A camera and area light are kept in a separate collection for review renders;
    # the GLB export excludes them, leaving a clean reusable asset kit.
    review = bpy.data.collections.new("KAIRO_Review_Only")
    scene.collection.children.link(review)
    bpy.ops.object.camera_add(location=(15, -19, 15))
    camera = bpy.context.object
    camera.name = "CAM_KAIRO_StreetKit_Review"
    camera.rotation_euler = (Vector((0, 2.2, 1.7)) - camera.location).to_track_quat("-Z", "Y").to_euler()
    move_to_kit(camera, review)
    scene.camera = camera
    bpy.ops.object.light_add(type="AREA", location=(0, -5, 13))
    light = bpy.context.object
    light.name = "LIGHT_KAIRO_Review_Softbox"
    light.data.energy = 1800
    light.data.shape = "DISK"
    light.data.size = 10
    move_to_kit(light, review)

    scene.render.engine = "BLENDER_EEVEE_NEXT"
    scene.render.resolution_x = 1200
    scene.render.resolution_y = 900
    scene.render.resolution_percentage = 100
    scene.view_settings.view_transform = "AgX"
    scene.world.color = (0.18, 0.18, 0.18)

    # Select only authored kit geometry for export.
    bpy.ops.object.select_all(action="DESELECT")
    export_objects = [obj for obj in collection.objects if obj.type == "MESH"]
    for obj in export_objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = export_objects[0] if export_objects else None
    os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=os.path.abspath(output_path),
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_yup=True,
        export_materials="EXPORT",
    )
    print(f"KAIRO street kit exported: {os.path.abspath(output_path)}")
    print(f"Exported mesh objects: {len(export_objects)}")


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", default=os.path.join(os.getcwd(), "kairo_coastal_street_kit.glb"))
    return parser.parse_args(argv)


if __name__ == "__main__":
    args = parse_args()
    create_scene(args.output)
