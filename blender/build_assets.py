"""
用程式建出遊戲的 3D 資產，並匯出成 .glb。

執行：
    blender --background --python blender/build_assets.py

或用 npm script（會連帶做壓縮）：
    npm run assets

為什麼用腳本而不是手動建模
--------------------------
企劃書原本寫「手動建模比較容易教學與重現」。實際做下來，腳本比手動更符合
那個目的：它進得了版本控制、可以重跑、改一個數字就能重新產出全部資產，
而且每個尺寸為什麼是這個值都能寫在註解裡。
你還是可以開 blender/out/*.blend 手動調整，再自己匯出覆蓋。

哪些東西**不在**這裡做
----------------------
豪宅的牆與室內擺設不在這裡建模。它們在 src/sim/arena.js 裡**同時是碰撞資料**，
由 Three.js 依那份資料生成。如果在 Blender 另外刻一份，視覺與碰撞就會分家，
玩家會撞到看不見的牆。

座標與單位
----------
Blender 是 Z 軸向上，glTF 是 Y 軸向上。匯出器會自動轉換，對應關係是
    Blender (x, y, z) → glTF (x, z, -y)
所以模型的「正面」要放在 Blender 的 -Y 方向，匯出後才會是 glTF 的 +Z，
也才會對上 scene.js 裡的 rotation.y = atan2(ax, az)。

1 單位 = 1 公尺，和模擬核心的座標一致。角色基礎碰撞半徑是 0.55。
"""

import math
import os
import sys

import bpy
import bmesh
from mathutils import Matrix, Vector

# ── 輸出位置 ──────────────────────────────────────────────
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
OUT_DIR = os.path.join(SCRIPT_DIR, "out")

# ── 材質設定 ──────────────────────────────────────────────
# 只用 Principled BSDF（企劃書 6.2 的決定），避免匯出後材質跑掉。
# 材質名稱很重要：Three.js 會依名稱找到 Petal / PetalStreak 來換花色。
MATERIALS = {
    "Petal":       {"color": (0.82, 0.26, 0.29), "roughness": 0.55},
    "PetalStreak": {"color": (0.82, 0.26, 0.29), "roughness": 0.55},
    "Stem":        {"color": (0.37, 0.54, 0.27), "roughness": 0.80},
    "Leaf":        {"color": (0.42, 0.61, 0.30), "roughness": 0.85},
    "BulbSkin":    {"color": (0.85, 0.77, 0.54), "roughness": 0.70},
    "BulbPaper":   {"color": (0.72, 0.60, 0.38), "roughness": 0.85},
    "Wood":        {"color": (0.49, 0.38, 0.26), "roughness": 0.75},
    "Brass":       {"color": (0.76, 0.60, 0.25), "roughness": 0.35, "metallic": 0.7},
    "Paper":       {"color": (0.92, 0.88, 0.80), "roughness": 0.90},
    "AphidBody":   {"color": (0.56, 0.74, 0.40), "roughness": 0.60},
    "AphidDark":   {"color": (0.25, 0.32, 0.18), "roughness": 0.55},
}


# 同一個資產裡，同名材質只建一份。
# 不這樣做的話兩片葉子會變成 Leaf 與 Leaf.001 兩個一模一樣的材質，
# 而 optimize.sh 因為要保住 Petal／PetalStreak 已經關掉了材質去重。
_material_cache = {}


def reset_scene():
    """清空場景，從乾淨狀態開始建下一個資產。"""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    _material_cache.clear()


def make_material(name):
    if name in _material_cache:
        return _material_cache[name]

    spec = MATERIALS[name]
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    r, g, b = spec["color"]
    bsdf.inputs["Base Color"].default_value = (r, g, b, 1.0)
    bsdf.inputs["Roughness"].default_value = spec["roughness"]
    bsdf.inputs["Metallic"].default_value = spec.get("metallic", 0.0)
    # 花朵是開口的杯狀，從側上方會看到內壁，所以不做背面剔除。
    # 這會讓 glTF 的 doubleSided 設為 true。
    mat.use_backface_culling = False

    _material_cache[name] = mat
    return mat


def new_mesh_object(name, material_names):
    """建一個空的 mesh 物件，並掛上指定的材質槽。"""
    mesh = bpy.data.meshes.new(name)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    for mat_name in material_names:
        obj.data.materials.append(make_material(mat_name))
    return obj


def revolve(bm, profile, segments):
    """
    依輪廓做旋轉曲面（像車床）。

    profile 是由下到上的 (半徑, 高度) 清單。回傳 [(面, 第幾等分)]，
    方便依等分指定材質——鬱金香的斑駁條紋就是靠這個分片的。

    半徑為 0 的兩端會收成單一頂點，不會產生退化的面。
    """
    rings = []
    for radius, z in profile:
        if radius <= 1e-6:
            rings.append([bm.verts.new((0.0, 0.0, z))])
            continue
        ring = []
        for i in range(segments):
            a = 2 * math.pi * i / segments
            ring.append(bm.verts.new((radius * math.cos(a), radius * math.sin(a), z)))
        rings.append(ring)

    bm.verts.ensure_lookup_table()
    faces = []

    for row, (lo, hi) in enumerate(zip(rings, rings[1:])):
        for i in range(segments):
            j = (i + 1) % segments
            if len(lo) == 1:                       # 下端收尖
                face = bm.faces.new((lo[0], hi[j], hi[i]))
            elif len(hi) == 1:                     # 上端收尖
                face = bm.faces.new((lo[i], lo[j], hi[0]))
            else:
                face = bm.faces.new((lo[i], lo[j], hi[j], hi[i]))
            faces.append((face, i, row))

    return faces


def finish(obj, bm, shade_smooth_angle=None):
    """把 bmesh 寫回物件，並視需要套用平滑著色。"""
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()
    if shade_smooth_angle is not None:
        for poly in obj.data.polygons:
            poly.use_smooth = True
        mod = obj.modifiers.new(name="Smooth", type="WEIGHTED_NORMAL")
        mod.keep_sharp = True


def export_glb(filename, objects):
    """把指定物件匯出成 .glb。"""
    os.makedirs(OUT_DIR, exist_ok=True)
    path = os.path.join(OUT_DIR, filename)

    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]

    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        use_selection=True,
        export_apply=True,          # 套用 modifier
        export_yup=True,            # glTF 標準：Y 軸向上
        export_materials="EXPORT",
        export_normals=True,
        export_texcoords=False,     # 目前全部靠頂點色與材質，不用貼圖
        export_cameras=False,
        export_lights=False,
    )

    tris = sum(len(o.data.loop_triangles) for o in objects if o.type == "MESH")
    size = os.path.getsize(path)
    print(f"[匯出] {filename:<16} {size/1024:7.1f} KB")
    return path


# ══════════════════════════════════════════════════════════
# 資產一：擬人化鬱金香（角色）
# ══════════════════════════════════════════════════════════
#
# 構造對應企劃書 4.3：花朵是頭、葉片是手臂、球根是腳。
# 總高約 1.85，footprint 半徑約 0.55，和原本的方塊暫代版一致，
# 所以 scene.js 裡依碰撞半徑縮放的邏輯不用改。

TULIP_HEIGHT = 1.85

# 花朵的等分數。分得細一點，斑紋才能做得窄；太粗會變成整片換色。
PETAL_COUNT = 16

# 斑駁的「火焰」：哪一等分要有條紋，以及從花瓣基部往上竄幾層。
#
# 這組數字是依文獻描述的外觀設計的——碎色是不規則的火焰狀與羽毛狀斑紋 [P2]，
# 從基部往上延伸，寬窄與高度都不一致，不是整齊的間隔條紋。
# 所以這裡刻意讓等分不等距（0、1 相鄰成一道寬紋），高度也各不相同。
#
# 花朵輪廓有 6 個點，也就是 5 層；數字越大，火焰竄得越高。
STREAK_FLAMES = {
    0: 5,
    1: 2,
    5: 4,
    6: 3,
    11: 5,
    12: 2,
}


def build_tulip():
    reset_scene()
    objs = []

    # ── 腳：球根 ──
    foot = new_mesh_object("TulipFoot", ["BulbSkin"])
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=10, v_segments=6, radius=0.26)
    # 壓扁成略帶尖端的球根形狀
    bmesh.ops.scale(bm, vec=Vector((1.0, 1.0, 0.72)), verts=bm.verts)
    bmesh.ops.translate(bm, vec=Vector((0, 0, 0.19)), verts=bm.verts)
    finish(foot, bm, shade_smooth_angle=True)
    objs.append(foot)

    # ── 莖 ──
    # 上緣停在花朵底部（z≈1.08），不要穿進花心裡。
    stem = new_mesh_object("TulipStem", ["Stem"])
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm, cap_ends=True, cap_tris=False, segments=8,
        radius1=0.09, radius2=0.07, depth=0.80,
    )
    bmesh.ops.translate(bm, vec=Vector((0, 0, 0.70)), verts=bm.verts)
    finish(stem, bm, shade_smooth_angle=True)
    objs.append(stem)

    # ── 葉片：手臂 ──
    for side, sign in (("L", -1), ("R", 1)):
        leaf = new_mesh_object(f"TulipLeaf{side}", ["Leaf"])
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1.0)
        # 拉成細長的葉子
        bmesh.ops.scale(bm, vec=Vector((0.52, 0.16, 0.05)), verts=bm.verts)
        # 往外、往上翹起
        rot = Matrix.Rotation(math.radians(sign * -22), 4, "Y")
        bmesh.ops.transform(bm, matrix=rot, verts=bm.verts)
        bmesh.ops.translate(bm, vec=Vector((sign * 0.30, 0, 0.78)), verts=bm.verts)
        finish(leaf, bm)
        objs.append(leaf)

    # ── 花朵：頭 ──
    #
    # 鬱金香的花型是杯狀（goblet）：底部收窄接上莖，中段最寬，
    # 接近開口處再微微收斂。早期版本直接用圓錐，結果看起來像漏斗。
    #
    # 不封頂，從側上方看得進花心，所以材質設了雙面。
    # 側面依等分切成兩種材質，感染時只把 PetalStreak 轉成淡色，
    # 花瓣上就會浮現不規則的斑駁條紋。
    head = new_mesh_object("TulipHead", ["Petal", "PetalStreak"])
    bm = bmesh.new()
    profile = [
        (0.09, 1.04),   # 底部，接莖
        (0.26, 1.18),
        (0.38, 1.36),
        (0.42, 1.56),   # 最寬處
        (0.40, 1.72),
        (0.34, 1.85),   # 開口略收
    ]
    for face, segment, row in revolve(bm, profile, PETAL_COUNT):
        # 只有該等分、且在火焰高度以下的面才屬於條紋材質
        face.material_index = 1 if row < STREAK_FLAMES.get(segment, 0) else 0
    finish(head, bm)
    objs.append(head)

    # ── 朝向指示 ──
    #
    # 玩家要一眼看出自己面向哪邊，所以給一個明確的尖喙而不是小圓點。
    # 放在 Blender 的 -Y，匯出後會變成 glTF 的 +Z，對上 scene.js 的
    # rotation.y = atan2(ax, az)。
    nose = new_mesh_object("TulipNose", ["Brass"])
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm, cap_ends=True, cap_tris=False, segments=6,
        radius1=0.11, radius2=0.0, depth=0.40,
    )
    # 繞 X 軸轉 +90 度：圓錐的 +Z 尖端會落到 -Y。
    # （轉 -90 會指到 +Y，也就是背後，只看得到底面的圓盤。）
    rot = Matrix.Rotation(math.radians(90), 4, "X")
    bmesh.ops.transform(bm, matrix=rot, verts=bm.verts)
    bmesh.ops.translate(bm, vec=Vector((0, -0.40, 1.46)), verts=bm.verts)
    finish(nose, bm, shade_smooth_angle=True)
    objs.append(nose)

    return export_glb("tulip.glb", objs)


# ══════════════════════════════════════════════════════════
# 資產二：球根（地上的拾取物）
# ══════════════════════════════════════════════════════════
#
# 半徑約 0.32，和 scene.js 原本的球一致。
# 做成水滴狀並加上外層的褐色乾皮，一眼看得出是鬱金香球根而不是石頭。

def build_bulb():
    reset_scene()
    objs = []

    body = new_mesh_object("BulbBody", ["BulbSkin"])
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=12, v_segments=8, radius=0.30)
    # 下寬上尖的水滴形
    for v in bm.verts:
        t = max(0.0, v.co.z / 0.30)
        v.co.x *= 1.0 - 0.28 * t
        v.co.y *= 1.0 - 0.28 * t
    bmesh.ops.scale(bm, vec=Vector((1.0, 1.0, 1.18)), verts=bm.verts)
    bmesh.ops.translate(bm, vec=Vector((0, 0, 0.30)), verts=bm.verts)
    finish(body, bm, shade_smooth_angle=True)
    objs.append(body)

    # 頂端的乾枯尖芽
    tip = new_mesh_object("BulbTip", ["BulbPaper"])
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm, cap_ends=True, cap_tris=False, segments=6,
        radius1=0.07, radius2=0.0, depth=0.20,
    )
    bmesh.ops.translate(bm, vec=Vector((0, 0, 0.68)), verts=bm.verts)
    finish(tip, bm, shade_smooth_angle=True)
    objs.append(tip)

    # 底部的根盤
    base = new_mesh_object("BulbBase", ["BulbPaper"])
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm, cap_ends=True, cap_tris=False, segments=10,
        radius1=0.16, radius2=0.11, depth=0.07,
    )
    bmesh.ops.translate(bm, vec=Vector((0, 0, 0.035)), verts=bm.verts)
    finish(base, bm)
    objs.append(base)

    return export_glb("bulb.glb", objs)


# ══════════════════════════════════════════════════════════
# 資產三：問答台
# ══════════════════════════════════════════════════════════
#
# 17 世紀的閱讀台造型：底座 + 柱 + 斜面檯板 + 一本攤開的書。
# 半徑約 1.2、高約 1.2，和 scene.js 原本的圓柱一致。
# 交易廳那一台只是換材質顏色，不另外做模型。

def build_station():
    reset_scene()
    objs = []

    base = new_mesh_object("StationBase", ["Wood"])
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm, cap_ends=True, cap_tris=False, segments=12,
        radius1=1.15, radius2=0.95, depth=0.18,
    )
    bmesh.ops.translate(bm, vec=Vector((0, 0, 0.09)), verts=bm.verts)
    finish(base, bm)
    objs.append(base)

    column = new_mesh_object("StationColumn", ["Wood"])
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm, cap_ends=True, cap_tris=False, segments=10,
        radius1=0.30, radius2=0.24, depth=0.78,
    )
    bmesh.ops.translate(bm, vec=Vector((0, 0, 0.57)), verts=bm.verts)
    finish(column, bm, shade_smooth_angle=True)
    objs.append(column)

    # 斜面檯板
    desk = new_mesh_object("StationDesk", ["Wood"])
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector((1.00, 0.72, 0.07)), verts=bm.verts)
    rot = Matrix.Rotation(math.radians(-20), 4, "X")
    bmesh.ops.transform(bm, matrix=rot, verts=bm.verts)
    bmesh.ops.translate(bm, vec=Vector((0, 0, 1.02)), verts=bm.verts)
    finish(desk, bm)
    objs.append(desk)

    # 攤開的書
    for sign in (-1, 1):
        page = new_mesh_object(f"StationPage{'L' if sign < 0 else 'R'}", ["Paper"])
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1.0)
        bmesh.ops.scale(bm, vec=Vector((0.40, 0.56, 0.025)), verts=bm.verts)
        rot = Matrix.Rotation(math.radians(-20), 4, "X")
        bmesh.ops.transform(bm, matrix=rot, verts=bm.verts)
        bmesh.ops.translate(bm, vec=Vector((sign * 0.22, 0.01, 1.09)), verts=bm.verts)
        finish(page, bm)
        objs.append(page)

    # 檯板邊緣的銅條，可用來做「可答題」的發光提示
    trim = new_mesh_object("StationTrim", ["Brass"])
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm, cap_ends=True, cap_tris=False, segments=12,
        radius1=0.99, radius2=0.99, depth=0.05,
    )
    bmesh.ops.translate(bm, vec=Vector((0, 0, 0.20)), verts=bm.verts)
    finish(trim, bm)
    objs.append(trim)

    return export_glb("station.glb", objs)


# ══════════════════════════════════════════════════════════
# 資產四：蚜蟲
# ══════════════════════════════════════════════════════════
#
# 很小（半徑約 0.22），但牠是整個遊戲的知識核心，
# 所以還是給牠口針——玩家看得到那根針，才會記得非持續性傳播是怎麼回事。

def build_aphid():
    reset_scene()
    objs = []

    body = new_mesh_object("AphidBody", ["AphidBody"])
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=10, v_segments=6, radius=0.20)
    bmesh.ops.scale(bm, vec=Vector((0.85, 1.15, 0.80)), verts=bm.verts)
    finish(body, bm, shade_smooth_angle=True)
    objs.append(body)

    # 口針：朝 -Y（匯出後是 glTF 的 +Z，也就是蚜蟲的正前方）
    stylet = new_mesh_object("AphidStylet", ["AphidDark"])
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm, cap_ends=True, cap_tris=False, segments=5,
        radius1=0.035, radius2=0.0, depth=0.26,
    )
    rot = Matrix.Rotation(math.radians(90), 4, "X")   # 尖端朝 -Y，也就是正前方
    bmesh.ops.transform(bm, matrix=rot, verts=bm.verts)
    bmesh.ops.translate(bm, vec=Vector((0, -0.30, -0.04)), verts=bm.verts)
    finish(stylet, bm, shade_smooth_angle=True)
    objs.append(stylet)

    # 腹管（cornicle）：蚜蟲的辨識特徵，尾端那對小管子
    for sign in (-1, 1):
        corn = new_mesh_object(f"AphidCornicle{'L' if sign < 0 else 'R'}", ["AphidDark"])
        bm = bmesh.new()
        bmesh.ops.create_cone(
            bm, cap_ends=True, cap_tris=False, segments=4,
            radius1=0.025, radius2=0.015, depth=0.14,
        )
        rot = Matrix.Rotation(math.radians(20), 4, "X")
        bmesh.ops.transform(bm, matrix=rot, verts=bm.verts)
        bmesh.ops.translate(bm, vec=Vector((sign * 0.09, 0.18, 0.10)), verts=bm.verts)
        finish(corn, bm)
        objs.append(corn)

    return export_glb("aphid.glb", objs)


# ══════════════════════════════════════════════════════════

def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    print("\n── 開始建模 ──")
    build_tulip()
    build_bulb()
    build_station()
    build_aphid()
    print("── 完成，輸出在 blender/out/ ──\n")


if __name__ == "__main__":
    main()
