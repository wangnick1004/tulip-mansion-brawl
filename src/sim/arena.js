/**
 * 豪宅地圖：四個區域，以牆分隔、留門相通。
 *
 * 座標系：x 向右、z 向下（俯視角），原點在地圖中心。
 * 牆是軸對齊矩形（AABB），碰撞用圓對矩形的推擠處理。
 *
 * 佈局（60 × 40）：
 *
 *     -30 ────────── 0 ────────── 30
 *  -20 ┌─────────┬──────────────┐
 *      │  溫室    │    大廳       │
 *      │ (遮蔽多) │   (開闊)      │
 *    0 ├─────────┼──────────────┤
 *      │ 球根地窖 │   交易廳      │
 *      │ (路窄)   │ (進階問答台)  │
 *   20 └─────────┴──────────────┘
 */

export const ARENA = {
  width: 60,
  depth: 40,
  halfWidth: 30,
  halfDepth: 20,
};

/** 區域定義，純粹用於顯示名稱與出生點分配 */
export const ROOMS = [
  { id: 'greenhouse', name: '溫室', min: [-30, -20], max: [-6, -2] },
  { id: 'hall', name: '大廳', min: [-6, -20], max: [30, -2] },
  { id: 'cellar', name: '球根地窖', min: [-30, 2], max: [-6, 20] },
  { id: 'exchange', name: '交易廳', min: [-6, 2], max: [30, 20] },
];

/**
 * 牆體。每道牆是 { min: [x, z], max: [x, z] }。
 * 外牆四道 + 內部隔牆（留門洞）。
 */
export const WALLS = buildWalls();

function buildWalls() {
  const t = 0.6; // 牆厚
  const { halfWidth: hw, halfDepth: hd } = ARENA;
  const walls = [
    // 外牆
    { min: [-hw - t, -hd - t], max: [hw + t, -hd] },
    { min: [-hw - t, hd], max: [hw + t, hd + t] },
    { min: [-hw - t, -hd - t], max: [-hw, hd + t] },
    { min: [hw, -hd - t], max: [hw + t, hd + t] },
  ];

  // 水平隔牆（z ≈ 0），在 x = -18 與 x = 12 各留一個門洞
  const gapsH = [
    [-20, -16],
    [10, 14],
  ];
  for (const seg of splitSpan(-hw, hw, gapsH)) {
    walls.push({ min: [seg[0], -t], max: [seg[1], t] });
  }

  // 垂直隔牆（x ≈ -6），在 z = -14 與 z = 10 各留一個門洞
  const gapsV = [
    [-16, -12],
    [8, 12],
  ];
  for (const seg of splitSpan(-hd, hd, gapsV)) {
    walls.push({ min: [-6 - t, seg[0]], max: [-6 + t, seg[1]] });
  }

  // 室內擺設：一樣會擋住移動，但高度較矮（prop: true），
  // 這樣俯視角才不會被自己房間的傢俱擋住視線。
  const props = [
    // 溫室的植栽檯：適合伏擊
    { min: [-26, -15.5], max: [-22, -13] },
    { min: [-18, -10], max: [-14, -7] },
    { min: [-26, -8], max: [-23, -5] },
    // 球根地窖的窄道隔板
    { min: [-24, 6], max: [-10, 7.2] },
    { min: [-24, 13], max: [-10, 14.2] },
    // 大廳的柱子
    { min: [10, -13], max: [12, -11] },
    { min: [20, -8], max: [22, -6] },
    // 交易廳的櫃台
    { min: [6, 9], max: [18, 10.4] },
  ];
  for (const p of props) walls.push({ ...p, prop: true });

  return walls;
}

/**
 * 把 [from, to] 這一段扣掉所有洞，回傳剩下的線段陣列。
 * @param {number} from
 * @param {number} to
 * @param {Array<[number, number]>} gaps 已排序、不重疊的洞
 */
function splitSpan(from, to, gaps) {
  const segments = [];
  let cursor = from;
  for (const [gs, ge] of gaps) {
    if (gs > cursor) segments.push([cursor, gs]);
    cursor = Math.max(cursor, ge);
  }
  if (cursor < to) segments.push([cursor, to]);
  return segments;
}

/**
 * 問答台位置。
 * 交易廳那一台只出進階題，獎勵最好（見企劃書 4.4）。
 */
export const QUIZ_STATIONS = [
  { id: 0, room: 'greenhouse', pos: [-20, -6], tier: 'basic' },
  { id: 1, room: 'hall', pos: [16, -16], tier: 'basic' },
  { id: 2, room: 'cellar', pos: [-16, 17], tier: 'basic' },
  { id: 3, room: 'exchange', pos: [12, 15], tier: 'advanced' },
];

/** 出生點，平均分散在四個區域 */
export const SPAWN_POINTS = [
  [-24, -17],
  [-10, -5],
  [2, -17],
  [26, -5],
  [-26, 4],
  [-12, 18],
  [4, 5],
  [26, 17],
];

/**
 * 圓形角色對所有牆的碰撞解算：把角色推出牆外。
 * 回傳修正後的位置。純函式，方便測試。
 *
 * @param {number} x
 * @param {number} z
 * @param {number} radius
 * @returns {{x: number, z: number, hit: boolean}}
 */
export function resolveCollision(x, z, radius) {
  let hit = false;
  // 兩次迭代，處理角落同時碰兩道牆的情況
  for (let iter = 0; iter < 2; iter++) {
    let moved = false;
    for (const w of WALLS) {
      // 找出矩形上離圓心最近的點
      const cx = clamp(x, w.min[0], w.max[0]);
      const cz = clamp(z, w.min[1], w.max[1]);
      let dx = x - cx;
      let dz = z - cz;
      let d2 = dx * dx + dz * dz;

      if (d2 >= radius * radius) continue;

      if (d2 > 1e-9) {
        // 圓心在矩形外：沿最短方向推出
        const d = Math.sqrt(d2);
        const push = radius - d;
        x += (dx / d) * push;
        z += (dz / d) * push;
      } else {
        // 圓心在矩形內：往最近的邊推出
        const left = x - w.min[0];
        const right = w.max[0] - x;
        const up = z - w.min[1];
        const down = w.max[1] - z;
        const min = Math.min(left, right, up, down);
        if (min === left) x = w.min[0] - radius;
        else if (min === right) x = w.max[0] + radius;
        else if (min === up) z = w.min[1] - radius;
        else z = w.max[1] + radius;
      }
      hit = true;
      moved = true;
    }
    if (!moved) break;
  }
  return { x, z, hit };
}

/** 位置是否在可行走範圍內（在場地內且不在牆裡） */
export function isWalkable(x, z, radius = 0) {
  if (
    x - radius < -ARENA.halfWidth ||
    x + radius > ARENA.halfWidth ||
    z - radius < -ARENA.halfDepth ||
    z + radius > ARENA.halfDepth
  ) {
    return false;
  }
  for (const w of WALLS) {
    const cx = clamp(x, w.min[0], w.max[0]);
    const cz = clamp(z, w.min[1], w.max[1]);
    const dx = x - cx;
    const dz = z - cz;
    if (dx * dx + dz * dz < radius * radius) return false;
    if (radius === 0 && x >= w.min[0] && x <= w.max[0] && z >= w.min[1] && z <= w.max[1]) {
      return false;
    }
  }
  return true;
}

/** 在場地內隨機找一個可行走的位置 */
export function randomWalkablePoint(rng, radius = 0.6, tries = 40) {
  for (let i = 0; i < tries; i++) {
    const x = rng.range(-ARENA.halfWidth + radius, ARENA.halfWidth - radius);
    const z = rng.range(-ARENA.halfDepth + radius, ARENA.halfDepth - radius);
    if (isWalkable(x, z, radius)) return { x, z };
  }
  // 退路：地圖正中央附近
  return { x: 0, z: -10 };
}

/** 座標落在哪個區域 */
export function roomAt(x, z) {
  for (const r of ROOMS) {
    if (x >= r.min[0] && x <= r.max[0] && z >= r.min[1] && z <= r.max[1]) return r;
  }
  return null;
}

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}
