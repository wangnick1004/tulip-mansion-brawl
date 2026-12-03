import test from 'node:test';
import assert from 'node:assert/strict';
import { Rng } from '../src/sim/rng.js';

test('相同種子產生相同序列', () => {
  const a = new Rng(42);
  const b = new Rng(42);
  for (let i = 0; i < 1000; i++) {
    assert.equal(a.next(), b.next());
  }
});

test('不同種子產生不同序列', () => {
  const a = new Rng(1);
  const b = new Rng(2);
  const sa = Array.from({ length: 20 }, () => a.next());
  const sb = Array.from({ length: 20 }, () => b.next());
  assert.notDeepEqual(sa, sb);
});

test('next() 落在 [0, 1)', () => {
  const r = new Rng(7);
  for (let i = 0; i < 5000; i++) {
    const v = r.next();
    assert.ok(v >= 0 && v < 1, `超出範圍：${v}`);
  }
});

test('int() 涵蓋端點且不越界', () => {
  const r = new Rng(3);
  const seen = new Set();
  for (let i = 0; i < 2000; i++) {
    const v = r.int(1, 4);
    assert.ok(Number.isInteger(v));
    assert.ok(v >= 1 && v <= 4);
    seen.add(v);
  }
  assert.deepEqual([...seen].sort(), [1, 2, 3, 4]);
});

test('shuffle 不改動原陣列，且元素不增減', () => {
  const r = new Rng(11);
  const src = [1, 2, 3, 4, 5, 6, 7, 8];
  const out = r.shuffle(src);
  assert.deepEqual(src, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(out.slice().sort((a, b) => a - b), src);
});

test('snapshot / restore 能還原序列', () => {
  const r = new Rng(99);
  for (let i = 0; i < 50; i++) r.next();
  const snap = r.snapshot();
  const after = Array.from({ length: 10 }, () => r.next());

  const r2 = new Rng(1);
  r2.restore(snap);
  const replay = Array.from({ length: 10 }, () => r2.next());

  assert.deepEqual(replay, after);
});
