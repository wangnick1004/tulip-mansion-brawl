/**
 * 第十輪：無盡模式、防止最強的太強、新技能卡、線上換人。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createState, step, emptyCommand, replacePlayer, currentMaxHp } from '../src/sim/simulation.js';
import { CATCHUP, MATCH_TICKS, PLAYER, TICK_RATE } from '../src/sim/constants.js';
import { CARDS_BY_ID, computeLoadout } from '../src/sim/cards.js';
import { loadQuestions } from './helpers.js';

const questions = loadQuestions();

function duel(opts = {}) {
  const state = createState({
    seed: 5,
    participants: [
      { id: 'a', name: '甲', isBot: false },
      { id: 'b', name: '乙', isBot: false },
    ],
    questions,
    ...opts,
  });
  const [a, b] = state.players;
  state.tick = PLAYER.spawnProtectTicks + 1;
  a.x = -11;
  a.z = 10;
  a.ax = 1;
  a.az = 0;
  b.x = -9.5;
  b.z = 10;
  return { state, a, b };
}

function tick(state, patch = {}) {
  const cmds = new Map(state.players.map((p) => [p.id, emptyCommand()]));
  for (const [id, c] of Object.entries(patch)) Object.assign(cmds.get(id), c);
  step(state, cmds);
}

function hit(state, a) {
  state.players.forEach((p) => (p.attackReadyAt = 0));
  tick(state, { [a.id]: { attack: true, ax: a.ax, az: a.az } });
}

test('無盡模式不會結束', () => {
  const { state } = duel({ endless: true });
  state.tick = MATCH_TICKS + 5;
  tick(state);
  assert.equal(state.status, 'running');
});

test('一般模式仍然在時間到時結束', () => {
  const { state } = duel();
  state.tick = MATCH_TICKS - 1;
  tick(state);
  assert.equal(state.status, 'ended');
});

test('懸賞：擊倒第一名的人直接拿到他的一部分球根', () => {
  const { state, a, b } = duel();
  b.bulbs = 45;
  b.maxHp = b.hp = currentMaxHp(b);
  tick(state);
  assert.equal(state.bountyId, 'b');

  const before = b.hp;
  hit(state, a);
  const dealt = before - b.hp;
  assert.equal(dealt, Math.round(PLAYER.attackDamage * CATCHUP.bountyDamageTakenMult));

  b.hp = 1;
  b.invulnUntil = 0;
  const aBefore = a.bulbs;
  hit(state, a);
  assert.equal(b.alive, false);
  assert.equal(a.bulbs - aBefore, Math.floor(45 * CATCHUP.bountyBonusRatio));
});

test('凋謝：球根太多會慢慢掉在腳邊', () => {
  const { state, a } = duel();
  a.bulbs = CATCHUP.wiltAbove + 10;
  const ground = state.bulbs.length;
  for (let i = 0; i < CATCHUP.wiltEveryTicks * 3; i++) tick(state);
  assert.ok(a.bulbs < CATCHUP.wiltAbove + 10, '應該掉了幾顆');
  assert.ok(a.bulbs >= CATCHUP.wiltAbove + 6, '不會一下子掉太多');
  assert.ok(state.bulbs.length > ground - 10, '掉的球根留在地上');
});

test('凋謝不會讓球根少於門檻', () => {
  const { state, a } = duel();
  a.bulbs = CATCHUP.wiltAbove;
  for (let i = 0; i < CATCHUP.wiltEveryTicks * 5; i++) tick(state);
  assert.ok(a.bulbs >= CATCHUP.wiltAbove);
});

test('鬱金香狂熱：傷害增加', () => {
  const { state, a, b } = duel();
  a.cards = { tulip_mania: 2 };
  a.loadout = computeLoadout(a.cards);
  const before = b.hp;
  hit(state, a);
  assert.equal(before - b.hp, PLAYER.attackDamage + 2 * CARDS_BY_ID.get('tulip_mania').damageBonus);
});

test('健康種球：受到的傷害減少', () => {
  const { state, a, b } = duel();
  b.cards = { clean_stock: 3 };
  b.loadout = computeLoadout(b.cards);
  const before = b.hp;
  hit(state, a);
  const r = CARDS_BY_ID.get('clean_stock').damageReduction;
  assert.equal(before - b.hp, Math.round(PLAYER.attackDamage * Math.pow(1 - r, 3)));
});

test('鱗莖養分：每秒回血，不超過上限', () => {
  const { state, a } = duel();
  a.cards = { bulb_reserve: 1 };
  a.loadout = computeLoadout(a.cards);
  a.hp = 50;
  for (let i = 0; i < TICK_RATE; i++) tick(state);
  assert.ok(Math.abs(a.hp - (50 + CARDS_BY_ID.get('bulb_reserve').regenPerSec)) < 0.01);
  a.hp = a.maxHp - 0.5;
  for (let i = 0; i < TICK_RATE; i++) tick(state);
  assert.equal(a.hp, a.maxHp);
});

test('多蛋白複製：打人會吸血', () => {
  const { state, a } = duel();
  a.cards = { polyprotein: 1 };
  a.loadout = computeLoadout(a.cards);
  a.hp = 50;
  hit(state, a);
  assert.ok(Math.abs(a.hp - (50 + PLAYER.attackDamage * 0.2)) < 0.01);
});

test('RT-qPCR 檢測：回血並清除感染', () => {
  const { state, a } = duel();
  a.cards = { rt_qpcr: 1 };
  a.loadout = computeLoadout(a.cards);
  a.hp = 20;
  a.infectedUntil = state.tick + 400;
  tick(state, { a: { use: 'rt_qpcr' } });
  assert.equal(a.hp, 20 + a.maxHp * 0.35);
  assert.equal(a.infectedUntil, 0);
});

test('線上換人：新加入的人從頭開始，舊的球根掉在地上', () => {
  const { state, b } = duel({ endless: true });
  b.bulbs = 12;
  b.cards = { roguing: 1 };
  const ground = state.bulbs.length;
  const p = replacePlayer(state, 1, { id: 'guest', name: '小明', isBot: false });
  assert.equal(p.id, 'guest');
  assert.equal(p.name, '小明');
  assert.equal(p.bulbs, 0);
  assert.deepEqual(p.cards, {});
  assert.equal(state.players[1], p);
  assert.ok(state.bulbs.length > ground);
  assert.equal(p.color, b.color, '花色跟著位置，不變');
});
