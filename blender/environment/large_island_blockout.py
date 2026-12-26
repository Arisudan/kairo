"""Procedural KAIRO large-island blockout for Blender 4.2+.

Run:
  blender -b --python blender/environment/large_island_blockout.py -- --output /tmp/kairo_large_island_blockout.glb

All coordinates are metres. Prototype only; not connected to the runtime.

Layout coordinates are (east, north) with a separate height. Blender is Z-up, so
they are written as (x=east, y=north, z=height). The glTF export turns that into
Y-up with north along -Z, matching the north-up map in the game.
"""
from __future__ import annotations
import argparse, math, os, sys
import bpy
from mathutils import Vector

COLLECTION = "KAIRO_Large_Island_Blockout"
COLORS = {
    "ocean": (0.035, 0.16, 0.21, 1), "sand": (0.78, 0.68, 0.50, 1),
    "rock": (0.34, 0.32, 0.28, 1), "grass": (0.28, 0.43, 0.23, 1),
    "highland": (0.20, 0.34, 0.20, 1), "road": (0.15, 0.17, 0.18, 1),
    "civic": (0.76, 0.61, 0.39, 1), "residential": (0.80, 0.72, 0.57, 1),
    "research": (0.26, 0.48, 0.51, 1), "harbour": (0.55, 0.40, 0.29, 1),
    "industrial": (0.48, 0.48, 0.43, 1), "innovation": (0.43, 0.56, 0.49, 1),
    "airport": (0.59, 0.62, 0.58, 1), "park": (0.38, 0.56, 0.31, 1),
    "water": (0.08, 0.30, 0.36, 1), "white": (0.91, 0.87, 0.77, 1),
}
MATERIALS = {}
DISTRICTS = [
    ("Civic_Core", "civic", 0, 0, 46, 38, "Town Hall, market square, civic services and transit"),
    ("North_Residential", "residential", -28, 53, 68, 46, "Homes, school, clinic, pocket parks and local shops"),
    ("East_Residential", "residential", 70, 22, 64, 48, "Mixed homes, apartments, sports ground and retail"),
    ("Research_Robotics", "research", -78, 20, 58, 48, "Robotics, mapping, computer vision and sensor labs"),
    ("Harbour_Marina", "harbour", 66, -58, 64, 44, "Passenger terminal, fishing quay, freight and marina"),
    ("Industrial_Logistics", "industrial", -76, -61, 64, 48, "Warehouse, sawmill, workshops and materials yard"),
    ("Innovation_Campus", "innovation", 0, -62, 52, 40, "Maker spaces, electronics studios and learning campus"),
    ("Coastal_Airport_Future", "airport", 84, 66, 54, 30, "Future regional airfield, hangars and perimeter access"),
    ("Central_Green_Lake", "park", -8, 94, 74, 30, "Hill park, freshwater pond, trails and lookout"),
]

def material(key):
    if key not in MATERIALS:
        m = bpy.data.materials.new("MAT_KAIRO_" + key)
        m.diffuse_color = COLORS[key]
        m.use_nodes = True
        bsdf = m.node_tree.nodes.get("Principled BSDF")
        bsdf.inputs["Base Color"].default_value = COLORS[key]
        bsdf.inputs["Roughness"].default_value = 0.86 if key != "water" else 0.3
        MATERIALS[key] = m
    return MATERIALS[key]

def add_cube(name, loc, dims, key, col, bevel=0.0):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    obj = bpy.context.object
    obj.name = name
    obj.dimensions = dims
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    for c in list(obj.users_collection): c.objects.unlink(obj)
    col.objects.link(obj)
    obj.data.materials.append(material(key))
    if bevel:
        mod = obj.modifiers.new("Soft_Edge", "BEVEL")
        mod.width, mod.segments = bevel, 2
    return obj

def coast_radius(a):
    wave = 1 + .055*math.sin(3*a+.5) + .035*math.sin(5*a-1.2) + .022*math.cos(8*a+.8)
    wave -= .12*math.exp(-((a-2.65)/.28)**2)
    wave -= .10*math.exp(-((a+.55)/.30)**2)
    return wave

def coast_point(a, fraction=1.0):
    # coast_radius expects an angle in (-pi, pi]; its two coves are not periodic.
    a = math.atan2(math.sin(a), math.cos(a))
    r = coast_radius(a) * fraction
    return 154*r*math.cos(a), 126*r*math.sin(a)

def height_at(x, n):
    ridge = 2.7*math.exp(-((x+22)/68)**2 - ((n-73)/34)**2)
    hill = 1.5*math.exp(-((x-72)/38)**2 - ((n+8)/46)**2)
    return max(.25, .55 + ridge + hill + .32*math.sin(x*.045)*math.cos(n*.038))

def add_mesh(name, verts, faces, key, col):
    mesh = bpy.data.meshes.new(name + "_Mesh")
    mesh.from_pydata(verts, [], faces)
    mesh.materials.append(material(key))
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    col.objects.link(obj)
    return obj

def build_terrain(col):
    # Polar rings out to the coastline, so the land meets the cliff with no gaps.
    segments, rings = 180, 40
    def vertex(x, n):
        return (x, n, height_at(x, n))
    verts = [vertex(0, 0)]
    for k in range(1, rings+1):
        verts.extend(vertex(*coast_point(2*math.pi*i/segments, k/rings)) for i in range(segments))
    def index(k, i):
        return 1 + (k-1)*segments + i % segments
    faces = [(0, index(1, i), index(1, i+1)) for i in range(segments)]
    shore = [False]*segments
    for k in range(1, rings):
        for i in range(segments):
            faces.append((index(k, i), index(k+1, i), index(k+1, i+1), index(k, i+1)))
            shore.append(k >= rings-3)
    obj = add_mesh("ENV_MainIsland_Terrain_314x260m", verts, faces, "grass", col)
    obj.data.materials.append(material("sand"))
    for poly,is_shore in zip(obj.data.polygons,shore):
        poly.use_smooth = True
        if is_shore: poly.material_index = 1
    obj["design_dimensions_m"] = "approximately 314 x 260 including headlands"
    obj["ring_segments"] = segments
    # A wall under the outer ring creates a natural cliff edge instead of a rectangular plinth.
    rim_verts = []
    for x,n,h in verts[index(rings, 0):]:
        rim_verts.extend([(x,n,h),(x,n,-1.15)])
    rim_faces = []
    for i in range(segments):
        j = (i+1) % segments
        rim_faces.append((2*i,2*i+1,2*j+1,2*j))
    add_mesh("ENV_Island_Coastal_Cliff_Rim", rim_verts, rim_faces, "rock", col)
    for i,(x,n,w,d,rot) in enumerate([
        (-122,-8,14,32,.12),(95,-65,18,12,-.30),(20,-108,38,8,.05),(-70,92,30,8,-.12)
    ]):
        add_patch(f"ENV_Beach_Sand_{i+1}",x,n,w,d,"sand",col,.08,rot)

def add_patch(name, x, n, w, d, key, col, lift, rot=0.0):
    """A flat-coloured rectangle that follows the ground, about 2 m per cell."""
    nx, ny = max(1, math.ceil(w/2)), max(1, math.ceil(d/2))
    cos_r, sin_r = math.cos(rot), math.sin(rot)
    verts = []
    for iy in range(ny+1):
        for ix in range(nx+1):
            dx, dn = w*(ix/nx - .5), d*(iy/ny - .5)
            px, pn = x + dx*cos_r - dn*sin_r, n + dx*sin_r + dn*cos_r
            verts.append((px, pn, height_at(px, pn)+lift))
    faces = [(a, a+1, a+nx+2, a+nx+1)
             for a in (iy*(nx+1)+ix for iy in range(ny) for ix in range(nx))]
    return add_mesh(name, verts, faces, key, col)

def add_road(name, points, width, col, key="road", lift=.22, skirt_to=None):
    """A flat mitred ribbon along the polyline, resampled every 2 m to follow the ground.

    A polyline that ends on its first point is closed into a loop. skirt_to adds
    side walls down to that height, for a walk that leaves the land.
    """
    pts = [Vector(p) for p in points]
    closed = points[0] == points[-1]
    if closed: pts.pop()
    count = len(pts)
    def normal(i):
        along = (pts[(i+1) % count] - pts[i]).normalized()
        return Vector((-along.y, along.x))
    mitres = []
    for i in range(count):
        before = normal(i-1) if closed or i else normal(i)
        after = normal(i) if closed or i < count-1 else before
        mitres.append((before+after) / (1 + before.dot(after)))
    samples = []
    for i in range(count if closed else count-1):
        j = (i+1) % count
        steps = max(1, math.ceil((pts[j]-pts[i]).length/2))
        samples.extend((pts[i].lerp(pts[j], k/steps), mitres[i].lerp(mitres[j], k/steps))
                       for k in range(steps))
    if not closed: samples.append((pts[-1], mitres[-1]))
    across = 4
    verts = []
    for p,mitre in samples:
        for k in range(across+1):
            q = p + mitre*width*(k/across - .5)
            verts.append((q.x, q.y, height_at(q.x, q.y)+lift))
    faces = []
    spans = len(samples) if closed else len(samples)-1
    for i in range(spans):
        a, b = i*(across+1), ((i+1) % len(samples))*(across+1)
        faces.extend((a+k, b+k, b+k+1, a+k+1) for k in range(across))
    if skirt_to is not None:
        for edge,flip in ((0, True), (across, False)):
            base = len(verts)
            top = [verts[i*(across+1)+edge] for i in range(len(samples))]
            for x,n,h in top:
                verts.extend([(x,n,h),(x,n,skirt_to)])
            for i in range(spans):
                a, b = base+2*i, base+2*((i+1) % len(samples))
                wall = (a, a+1, b+1, b)
                faces.append(wall[::-1] if flip else wall)
    obj = add_mesh(name, verts, faces, key, col)
    obj["width_m"] = width
    return obj

def build_roads(col):
    roads = [
      ("ROAD_Coastal_Ring_12m",[(-112,-60),(-92,-82),(-62,-108),(0,-112),(64,-100),(100,-65),(125,-20),(125,20),(100,70),(55,95),(0,104),(-55,90),(-100,50),(-125,5),(-112,-60)],12),
      ("ROAD_Civic_EastWest_10m",[(-118,0),(-80,0),(-44,0),(0,0),(42,2),(82,18),(118,44)],10),
      ("ROAD_West_NorthSouth_8m",[(-76,94),(-72,58),(-70,20),(-50,-20),(-48,-62),(-38,-100)],8),
      ("ROAD_East_NorthSouth_8m",[(96,88),(88,55),(82,20),(78,-20),(80,-62),(78,-90)],8),
      ("ROAD_Innovation_Spine_8m",[(0,102),(0,66),(0,32),(0,0),(0,-30),(0,-62),(12,-102)],8),
      ("ROAD_North_Local_7m",[(-58,48),(-20,46),(12,44),(40,48)],7),
      ("ROAD_West_Local_7m",[(-106,28),(-82,40),(-52,36),(-36,18)],7),
      ("ROAD_East_Local_7m",[(42,42),(72,52),(104,42),(120,20)],7),
      ("ROAD_Industrial_Local_7m",[(-110,-45),(-78,-50),(-48,-48),(-22,-52)],7),
      ("ROAD_Harbour_Local_7m",[(34,-42),(58,-42),(82,-46),(96,-60)],7),
      ("ROAD_South_Local_7m",[(-36,-82),(-10,-88),(18,-84),(42,-76)],7),
    ]
    # A few millimetres apart, so crossing roads do not z-fight.
    for i,(name,pts,width) in enumerate(roads): add_road(name,pts,width,col,lift=.22+.004*i)

def build_zones(col):
    for i,(name,key,x,z,w,d,purpose) in enumerate(DISTRICTS,1):
        pad = add_patch(f"ZONE_{i:02d}_{name}",x,z,w,d,key,col,.12)
        pad["district"],pad["purpose"],pad["dimensions_m"] = name,purpose,f"{w} x {d}"
        for j,(dx,dz) in enumerate([(-w/2,-d/2),(w/2,-d/2),(w/2,d/2),(-w/2,d/2)],1):
            add_cube(f"ZONE_{i:02d}_Corner_{j}",(x+dx,z+dz,height_at(x+dx,z+dz)+.9),(.45,.45,1.8),"white",col,.08)

def build_waterfront(col):
    add_patch("HARB_Basin_Water",66,-78,42,20,"water",col,.16)
    for i,x in enumerate((50,66,82),1):
        add_cube(f"HARB_Pier_{i}",(x,-72,height_at(x,-72)+.70),(4,22,.55),"harbour",col,.12)
    add_road("HARB_Breakwater_Walk",[(48,-94),(64,-104),(86,-104),(108,-92)],4,col,"rock",.3,skirt_to=-1.15)
    add_patch("PARK_Lake_Indicative",-8,94,28,12,"water",col,.18)
    add_road("PROMENADE_Civic_Waterfront",[(-28,-18),(-8,-23),(14,-22),(38,-16)],5,col,"sand",.26)

def review_setup(scene):
    review = bpy.data.collections.new("KAIRO_Review_Only")
    scene.collection.children.link(review)
    bpy.ops.object.camera_add(location=(250,-290,250))
    cam = bpy.context.object
    cam.name = "CAM_Large_Island_Overview"
    cam.rotation_euler = (Vector((0,0,0))-cam.location).to_track_quat("-Z","Y").to_euler()
    cam.data.type,cam.data.ortho_scale = "ORTHO",390
    for c in list(cam.users_collection): c.objects.unlink(cam)
    review.objects.link(cam)
    scene.camera = cam
    bpy.ops.object.light_add(type="AREA",location=(0,-20,170))
    light = bpy.context.object
    light.name = "LIGHT_Large_Island_Review"
    light.data.energy,light.data.shape,light.data.size = 18000,"DISK",150
    for c in list(light.users_collection): c.objects.unlink(light)
    review.objects.link(light)
    scene.render.engine = "BLENDER_EEVEE_NEXT"
    scene.render.resolution_x,scene.render.resolution_y = 1600,1200
    scene.render.resolution_percentage = 75
    scene.view_settings.view_transform = "AgX"

def create_scene(output_path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    scene.world = bpy.data.worlds.new("KAIRO_Island_Review_World")
    scene.world.color = (.04,.11,.15)
    col = bpy.data.collections.new(COLLECTION)
    scene.collection.children.link(col)
    add_cube("ENV_Ocean_Plane_440x380m",(0,0,-1.25),(440,380,.3),"ocean",col)
    build_terrain(col)
    build_roads(col)
    build_zones(col)
    build_waterfront(col)
    review_setup(scene)
    bpy.ops.object.select_all(action="DESELECT")
    exports = [o for o in col.objects if o.type == "MESH"]
    for obj in exports: obj.select_set(True)
    bpy.context.view_layer.objects.active = exports[0]
    os.makedirs(os.path.dirname(os.path.abspath(output_path)),exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=os.path.abspath(output_path),export_format="GLB",
        use_selection=True,export_apply=True,export_yup=True,export_materials="EXPORT")
    print(f"KAIRO island blockout: {output_path}; objects={len(exports)}; districts={len(DISTRICTS)}")

def parse_args():
    argv = sys.argv[sys.argv.index("--")+1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--output",default=os.path.join(os.getcwd(),"kairo_large_island_blockout.glb"))
    return parser.parse_args(argv)

if __name__ == "__main__":
    create_scene(parse_args().output)
