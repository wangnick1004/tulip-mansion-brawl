import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ARENA,
  WALLS,
  QUIZ_STATIONS,
  SPAWN_POINTS,
  resolveCollision,
  isWalkable,
  randomWalkablePoint,
  roomAt,
} from '../src/sim/arena.js';
import { Rng } from '../src/sim/rng.js';

test('所有出生點都可行走', () => {
  for (const [x, z] of SPAWN_POINTS) {
    assert.ok(isWalkable(x, z, 0.6), `出生點 (${x}, ${z}) 卡在牆裡`);
  }
});

test('所有問答台都可行走，而且彼此不重疊', () => {
  for (const s of QUIZ_STATIONS) {
    assert.ok(isWalkable(s.pos[0], s.pos[1], 0.8), `問答台 ${s.id} 卡在牆裡`);
  }
  for (let i = 0; i < QUIZ_STATIONS.length; i++) {
    for (let j = i + 1; j < QUIZ_STATIONS.length; j++) {
      const a = QUIZ_STATIONS[i].pos;
      const b = QUIZ_STATIONS[j].pos;
      assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) > 6, `問答台 ${i} 與 ${j} 太近`);
    }
  }
});

test('四個區域各有一台問答台', () => {
  const rooms = new Set(QUIZ_STATIONS.map((s) => s.room));
  assert.equal(rooms.size, 4);
});

test('只有交易廳那一台出進階題', () => {
  const advanced = QUIZ_STATIONS.filter((s) => s.tier === 'advanced');
  assert.equal(advanced.length, 1);
  assert.equal(advanced[0].room, 'exchange');
});

test('碰撞解算會把角色推出牆外', () => {
  const w = WALLS.find((x) => x.max[0] - x.min[0] > 1 && x.max[1] - x.min[1] > 1) ?? WALLS[4];
  const cx = (w.min[0] + w.max[0]) / 2;
  const cz = (w.min[1] + w.max[1]) / 2;

  const r = 0.6;
  const out = resolveCollision(cx, cz, r);
  // 推出後應該不再與該牆重疊
  const nx = Math.max(w.min[0], Math.min(out.x, w.max[0]));
  const nz = Math.max(w.min[1], Math.min(out.z, w.max[1]));
  const d = Math.hypot(out.x - nx, out.z - nz);
  assert.ok(out.hit, '應該偵測到碰撞');
  assert.ok(d >= r - 1e-6, `推出距離不足：${d} < ${r}`);
});

test('沒碰到牆時位置不變', () => {
  // 大廳中央附近的空地
  const out = resolveCollision(0, -10, 0.6);
  assert.equal(out.hit, false);
  assert.equal(out.x, 0);
  assert.equal(out.z, -10);
});

test('randomWalkablePoint 一定回傳可行走的位置', () => {
  const rng = new Rng(5);
  for (let i = 0; i < 300; i++) {
    const p = randomWalkablePoint(rng, 0.6);
    assert.ok(isWalkable(p.x, p.z, 0.6), `(${p.x}, ${p.z}) 不可行走`);
  }
});

test('場地邊界外不可行走', () => {
  assert.equal(isWalkable(ARENA.halfWidth + 1, 0, 0.5), false);
  assert.equal(isWalkable(0, ARENA.halfDepth + 1, 0.5), false);
});

test('roomAt 能辨識四個區域', () => {
  assert.equal(roomAt(-20, -10)?.id, 'greenhouse');
  assert.equal(roomAt(10, -10)?.id, 'hall');
  assert.equal(roomAt(-20, 10)?.id, 'cellar');
  assert.equal(roomAt(10, 10)?.id, 'exchange');
});
