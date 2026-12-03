# 3D 資產

## 怎麼重新產生

```bash
npm run assets
```

這會做兩件事：用 Blender 跑 `build_assets.py` 建模並匯出 `.glb` 到 `blender/out/`，再用 `optimize.sh` 最佳化後放到 `public/models/`。

只想重跑其中一步：

```bash
blender --background --python blender/build_assets.py
```

```bash
./blender/optimize.sh
```

## 環境

- **Blender 5.3.0**。企劃書原本寫 5.2 LTS，實機裝的是 5.3，就沿用了。腳本沒有用到版本專屬的 API，兩個版本都能跑。若要嚴格對齊 LTS 的支援期限（到 2028 年 7 月），改裝 5.2 LTS 即可。
- **@gltf-transform/cli**：已在 `devDependencies` 裡，`npm install` 就會裝好。

## 為什麼用腳本而不是手動建模

企劃書原本的理由是「手動建模比較容易教學與重現」。實際做下來，腳本在這兩點上都更好：

- 進得了版本控制，改了什麼一眼看得出來
- 可以重跑，不會有「那個檔案是怎麼做出來的」的問題
- 每個尺寸為什麼是這個值，可以直接寫在註解裡

你還是可以手動改：跑完腳本後開 `blender/out/*.glb`，調整完自己匯出覆蓋即可。只是下次跑 `npm run assets` 會蓋掉，所以長期的修改建議改回腳本裡。

## 有哪些資產

| 檔案 | 內容 | 材質 |
|---|---|---|
| `tulip.glb` | 擬人化鬱金香角色：球根是腳、莖、葉片是手臂、杯狀花朵是頭、銅色尖喙標示朝向 | `Petal`、`PetalStreak`、`Stem`、`Leaf`、`BulbSkin`、`Brass` |
| `bulb.glb` | 地上的球根拾取物 | `BulbSkin`、`BulbPaper` |
| `station.glb` | 問答台（17 世紀閱讀台造型） | `Wood`、`Paper`、`Brass` |
| `aphid.glb` | 蚜蟲，含口針與腹管 | `AphidBody`、`AphidDark` |

## 哪些東西不在這裡做

**豪宅的牆與室內擺設不是 Blender 資產。**

它們在 `src/sim/arena.js` 裡**同時是碰撞資料**，由 `src/render/scene.js` 依那份資料生成幾何。如果在 Blender 另外刻一份模型，視覺與碰撞就會分家，玩家會撞到看不見的牆，或是穿過看得見的牆。

要改豪宅格局，改 `arena.js` 的 `WALLS`，視覺會自動跟上。

## 兩個容易踩到的坑

### 一、模型的正面要朝 Blender 的 -Y

Blender 是 Z 軸向上，glTF 是 Y 軸向上，匯出器的轉換是：

```
Blender (x, y, z) → glTF (x, z, -y)
```

所以 Blender 的 **-Y** 會變成 glTF 的 **+Z**。`scene.js` 用 `rotation.y = atan2(ax, az)` 決定朝向，aim 預設 `az = 1`（+Z），因此模型的正面必須放在 Blender 的 -Y。

連帶的陷阱：圓錐預設尖端朝 +Z，要讓它指向 -Y 得**繞 X 軸轉 +90 度**。轉 -90 會指到 +Y，也就是背後——那時只看得到圓錐的底面圓盤，像黏了一顆小球。鬱金香的尖喙與蚜蟲的口針一開始都犯了這個錯。

### 二、`dedup` 不能去重材質

`optimize.sh` 裡的 `gltf-transform dedup` 一定要帶 `--materials false`。

鬱金香的 `Petal` 與 `PetalStreak` 在建模階段**刻意完全相同**，要到執行期才依感染狀態分開——`scene.js` 會把 `PetalStreak` 轉成淡色，花瓣上就浮現斑駁條紋。`dedup` 預設會把兩個一模一樣的材質合併成一個，結果是整朵花一起變色，斑駁效果完全消失。

這個問題在檔案層級看不出來（模型依然正常），只有在遊戲裡才會發現，所以那行註解不要拿掉。

## 斑駁條紋是怎麼做的

花朵用旋轉曲面（`revolve()`）建出杯型，側面切成 16 等分、5 層。`STREAK_FLAMES` 指定哪幾等分要有條紋、以及從基部往上竄幾層：

```python
STREAK_FLAMES = {0: 5, 1: 2, 5: 4, 6: 3, 11: 5, 12: 2}
```

等分刻意不等距（0 與 1 相鄰，形成一道寬紋），高度也各不相同，因為文獻描述的碎色是**不規則的火焰狀與羽毛狀**斑紋 [P2]，不是整齊的間隔條紋。

這些面被指定成 `PetalStreak` 材質。執行期：

- 健康：`PetalStreak` = 花色 → 看不出條紋
- 感染且顯症：`PetalStreak` = 淡色 → 浮現火焰紋
- 感染但不顯症（白、黃品種）：`PetalStreak` = 花色 → **看起來完全正常**

最後一種就是隱性帶原 [R2]，遊戲裡看不出來的傳染源。

## Meshopt 壓縮目前是關閉的

實測四個資產壓縮只省 7 KB，而瀏覽器端要多載入約 27 KB 的 MeshoptDecoder，淨結果是變大。所以現階段只做 `dedup` 與 `prune`。

等資產長大（豪宅細節、角色動畫）再打開：

```bash
MESHOPT=1 ./blender/optimize.sh
```

打開後要在 `src/render/assets.js` 掛上解碼器：

```js
loader.setMeshoptDecoder(MeshoptDecoder);
```

選 Meshopt 而不是 Draco 的理由是 Meshopt 也能壓縮動畫，之後加走路動畫不用換管線。
