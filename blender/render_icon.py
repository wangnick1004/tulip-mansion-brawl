"""
App 圖示：把遊戲裡的擬人化鬱金香算成 PNG。

手機「加入主畫面」時用的圖示。直接用遊戲模型去算，圖示與角色永遠長得一樣。

用法（在專案根目錄）：
    blender --background --python blender/render_icon.py

輸出 blender/out/icon-raw.png（1024×1024），再由 scripts/make_icons.py 裁成各種尺寸。
"""

import math
import os

import bpy

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "public", "models", "tulip.glb")
OUT_DIR = os.path.join(ROOT, "blender", "out")
OUT = os.path.join(OUT_DIR, "icon-raw.png")

# 與遊戲 HUD 相同的色票
BG = (0x1A / 255, 0x14 / 255, 0x10 / 255)
PETAL = (0xD1 / 255, 0x43 / 255, 0x4A / 255)


def srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene

    bpy.ops.import_scene.gltf(filepath=SRC)
    meshes = [o for o in scene.objects if o.type == "MESH"]

    # 花瓣上紅色（遊戲裡依玩家換色，圖示固定用紅色）
    for o in meshes:
        for slot in o.material_slots:
            m = slot.material
            if m and m.name.startswith("Petal") and m.use_nodes:
                bsdf = m.node_tree.nodes.get("Principled BSDF")
                if bsdf:
                    bsdf.inputs["Base Color"].default_value = (
                        *[srgb_to_linear(c) for c in PETAL],
                        1,
                    )

    # 找出模型範圍，讓相機對準
    xs, ys, zs = [], [], []
    for o in meshes:
        for v in o.bound_box:
            w = o.matrix_world @ __import__("mathutils").Vector(v)
            xs.append(w.x)
            ys.append(w.y)
            zs.append(w.z)
    cx, cy = (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2
    cz = (min(zs) + max(zs)) / 2
    height = max(zs) - min(zs)

    # 正交相機，稍微俯視、從斜前方看，臉（銅色口針）朝向觀眾
    cam_data = bpy.data.cameras.new("Cam")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = height * 1.32
    cam = bpy.data.objects.new("Cam", cam_data)
    scene.collection.objects.link(cam)
    dist = 10
    yaw = math.radians(-28)
    pitch = math.radians(14)
    cam.location = (
        cx + dist * math.sin(yaw) * math.cos(pitch) * -1,
        cy - dist * math.cos(yaw) * math.cos(pitch),
        cz + dist * math.sin(pitch),
    )
    direction = __import__("mathutils").Vector((cx, cy, cz)) - cam.location
    cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    scene.camera = cam

    # 燈光：主光加輪廓光
    for name, energy, loc in [
        ("Key", 4.0, (-3, -4, 6)),
        ("Rim", 2.5, (4, 3, 4)),
    ]:
        ld = bpy.data.lights.new(name, "SUN")
        ld.energy = energy
        lo = bpy.data.objects.new(name, ld)
        lo.location = loc
        lo.rotation_euler = (
            (__import__("mathutils").Vector((cx, cy, cz)) - __import__("mathutils").Vector(loc))
            .to_track_quat("-Z", "Y")
            .to_euler()
        )
        scene.collection.objects.link(lo)

    world = bpy.data.worlds.new("World")
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    bg.inputs["Color"].default_value = (*[srgb_to_linear(c) for c in BG], 1)
    bg.inputs["Strength"].default_value = 1.0
    scene.world = world

    scene.render.engine = "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in [
        e.identifier for e in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items
    ] else "BLENDER_EEVEE"
    scene.render.resolution_x = 1024
    scene.render.resolution_y = 1024
    scene.render.film_transparent = False
    scene.view_settings.view_transform = "Standard"
    scene.render.image_settings.file_format = "PNG"
    scene.render.filepath = OUT
    bpy.ops.render.render(write_still=True)
    print("icon written:", OUT)


main()
