#!/usr/bin/env bash
#
# 把 blender/out/*.glb 最佳化後放到 public/models/。
#
# 順序很重要：先做會改動幾何的步驟（dedup、prune），最後才做 meshopt 壓縮。
# 壓縮必須是最後一步，否則後續操作會解壓再重壓，既慢又可能壞掉
# （企劃書 6.2 [T5][T6]）。
#
# Meshopt 為什麼預設關閉
# ----------------------
# 實際量過：目前四個資產壓縮前 35.7 KB、壓縮後 28.9 KB，只省 7 KB。
# 但瀏覽器端要多載入 MeshoptDecoder（約 27 KB），淨結果是**變大**。
# 所以現階段只做 dedup 與 prune，不壓縮。
#
# 等資產長大再打開它：豪宅細節、角色動畫進來之後，省下的量會遠超過
# 解碼器的固定成本。屆時把 MESHOPT 設成 1，並在 scene.js 掛上
# GLTFLoader.setMeshoptDecoder(MeshoptDecoder) 即可。
#
#     MESHOPT=1 ./blender/optimize.sh
#
# 選 Meshopt 而不是 Draco 的理由：Meshopt 也能壓縮動畫，之後角色要加
# 走路動畫時不用換管線。
#
# 執行：npm run assets（會先跑 Blender 再跑這支）

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC="$ROOT/blender/out"
DST="$ROOT/public/models"
GLTF="$ROOT/node_modules/.bin/gltf-transform"
MESHOPT="${MESHOPT:-0}"

mkdir -p "$DST"

echo ""
if [ "$MESHOPT" = "1" ]; then
  echo "── 最佳化資產（含 Meshopt 壓縮）──"
else
  echo "── 最佳化資產（dedup + prune，不壓縮）──"
fi

total_before=0
total_after=0

for file in "$SRC"/*.glb; do
  name="$(basename "$file")"
  out="$DST/$name"

  before=$(stat -f%z "$file" 2>/dev/null || stat -c%s "$file")

  # dedup：合併重複的 accessor 與 mesh
  #
  # --materials false 很重要，不能拿掉。
  # 鬱金香的 Petal 與 PetalStreak 在建模階段**刻意完全相同**，要到執行期
  # 才會依感染狀態分開（條紋轉成淡色）。dedup 預設會把兩個一模一樣的材質
  # 合併成一個，結果就是整朵花一起變色，斑駁效果整個不見。
  # 這個問題在檔案層級看不出來，只有在遊戲裡才會發現。
  #
  # prune：移除沒有被用到的資料
  "$GLTF" dedup "$file" "$out" --materials false >/dev/null 2>&1
  "$GLTF" prune "$out" "$out" >/dev/null 2>&1

  # meshopt 一定放最後一步
  if [ "$MESHOPT" = "1" ]; then
    "$GLTF" meshopt "$out" "$out" >/dev/null 2>&1
  fi

  after=$(stat -f%z "$out" 2>/dev/null || stat -c%s "$out")
  total_before=$((total_before + before))
  total_after=$((total_after + after))

  printf "  %-14s %7.1f KB → %7.1f KB\n" \
    "$name" \
    "$(echo "$before" | awk '{print $1/1024}')" \
    "$(echo "$after" | awk '{print $1/1024}')"
done

echo "  ────────────────────────────────────"
printf "  %-14s %7.1f KB → %7.1f KB\n" "合計" \
  "$(echo "$total_before" | awk '{print $1/1024}')" \
  "$(echo "$total_after" | awk '{print $1/1024}')"
echo ""
echo "輸出：public/models/"
echo ""
