"""
把 Blender 算出來的圖示（blender/out/icon-raw.png）縮成各平台需要的尺寸。

    python3 scripts/make_icons.py

輸出到 public/icons/，這些檔案會進版本控制（CI 不跑 Blender）。
"""

from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "blender" / "out" / "icon-raw.png"
OUT = ROOT / "public" / "icons"

SIZES = {
    "apple-touch-icon.png": 180,  # iOS 加入主畫面
    "icon-192.png": 192,
    "icon-512.png": 512,
}


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    img = Image.open(SRC).convert("RGB")  # iOS 圖示不能有透明
    for name, size in SIZES.items():
        img.resize((size, size), Image.LANCZOS).save(OUT / name, optimize=True)
        print(name, size)


if __name__ == "__main__":
    main()
