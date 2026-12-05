/**
 * 第十二輪：真人玩家自動取的名字。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { randomName, NAME_PARTS } from '../src/net/names.js';
import { cleanName, NAME_MAX } from '../src/net/protocol.js';

test('每一種組合都不超過名字上限，清理後不變', () => {
  for (const a of NAME_PARTS.ADJ) {
    for (const n of NAME_PARTS.NOUN) {
      const name = a + n;
      assert.ok(name.length <= NAME_MAX, `${name} 太長`);
      assert.equal(cleanName(name), name);
    }
  }
});

test('不會和電腦的名字混淆', () => {
  for (let i = 0; i < 200; i++) assert.ok(!randomName().startsWith('電腦'));
});

test('名字有變化', () => {
  const seen = new Set(Array.from({ length: 50 }, () => randomName()));
  assert.ok(seen.size > 20);
});
