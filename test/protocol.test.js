/**
 * 線上快照：伺服器編碼、瀏覽器解碼之後，畫面層需要的東西要一模一樣。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../src/sim/match.js';
import {
  encodeShared,
  encodePrivate,
  applySnapshot,
  createClientState,
  mergeCommand,
  cleanName,
  cleanText,
} from '../src/net/protocol.js';
import { attackWouldHit } from '../src/sim/simulation.js';
import { loadQuestions } from './helpers.js';

const questions = loadQuestions();

function roundTrip(match, selfId, client = createClientState(questions), withBulbs = true) {
  const s = match.state;
  const msg = { ...encodeShared(s, s.events, withBulbs), me: encodePrivate(s, selfId) };
  // 實際會經過 JSON
  return applySnapshot(client, JSON.parse(JSON.stringify(msg)), selfId);
}

test('快照來回之後，角色、球根、蚜蟲都一致', () => {
  const m = new Match({ seed: 3, questions, endless: true });
  m.addHuman('me', '小明');
  for (let i = 0; i < 200; i++) m.tick();
  const c = roundTrip(m, 'me');
  const s = m.state;

  assert.equal(c.tick, s.tick);
  assert.equal(c.players.length, s.players.length);
  for (const p of s.players) {
    const q = c.players.find((x) => x.id === p.id);
    assert.ok(q, `少了 ${p.id}`);
    assert.equal(q.name, p.name);
    assert.equal(q.color, p.color);
    assert.equal(q.bulbs, p.bulbs);
    assert.equal(q.alive, p.alive);
    assert.ok(Math.abs(q.x - p.x) < 0.01 && Math.abs(q.z - p.z) < 0.01);
    assert.deepEqual(q.cards, p.cards);
    assert.deepEqual(q.loadout, p.loadout);
  }
  assert.equal(c.bulbs.length, s.bulbs.length);
  assert.equal(c.aphids.length, s.aphids.length);
  assert.equal(c.players.find((p) => p.id === 'me').name, '小明');
});

test('答題內容只送給本人，選卡時拿到卡片資料', () => {
  const m = new Match({ seed: 4, questions, endless: true });
  m.addHuman('me', 'A');
  m.addHuman('you', 'B');
  const me = m.state.players.find((p) => p.id === 'me');
  me.quiz = { stationId: 0, tier: 'basic', questionId: questions[0].id, order: [1, 0, 2, 3], phase: 'answering', endsAt: 999, choices: null };

  const mine = roundTrip(m, 'me');
  assert.equal(mine.players.find((p) => p.id === 'me').quiz.questionId, questions[0].id);

  const theirs = roundTrip(m, 'you');
  const seen = theirs.players.find((p) => p.id === 'me').quiz;
  assert.ok(seen, '別人看得到我在答題（畫面變半透明）');
  assert.equal(seen.questionId, undefined, '但看不到題目');

  me.quiz.phase = 'picking';
  me.quiz.choices = [{ id: 'roguing' }, { id: 'tulip_mania' }];
  const pick = roundTrip(m, 'me');
  assert.deepEqual(pick.players.find((p) => p.id === 'me').quiz.choices.map((c) => c.name), ['拔除', '鬱金香狂熱']);
});

test('攻擊鍵發亮的判斷在解碼後的狀態上照樣能用', () => {
  const m = new Match({ seed: 5, questions, endless: true });
  m.addHuman('me', 'A');
  const s = m.state;
  const me = s.players.find((p) => p.id === 'me');
  const other = s.players.find((p) => p.id !== 'me');
  me.x = -11;
  me.z = 10;
  me.ax = 1;
  me.az = 0;
  other.x = -9.5;
  other.z = 10;
  other.alive = true;
  other.quiz = null;
  s.tick = 100;
  other.invulnUntil = 0;
  const c = roundTrip(m, 'me');
  const cme = c.players.find((p) => p.id === 'me');
  assert.equal(attackWouldHit(c, cme), attackWouldHit(s, me));
});

test('沒有變動時不送球根，本地保留上一份', () => {
  const m = new Match({ seed: 6, questions, endless: true });
  m.addHuman('me', 'A');
  const c = roundTrip(m, 'me');
  const n = c.bulbs.length;
  roundTrip(m, 'me', c, false);
  assert.equal(c.bulbs.length, n);
});

test('有人離開，位置換回電腦', () => {
  const m = new Match({ seed: 7, questions, endless: true });
  m.addHuman('a', 'A');
  m.addHuman('b', 'B');
  assert.equal(m.humanCount, 2);
  m.removeHuman('a');
  assert.equal(m.humanCount, 1);
  assert.equal(m.state.players.length, 8);
  const ids = m.state.players.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length, 'id 不能重複');
});

test('房間滿了就加不進去', () => {
  const m = new Match({ seed: 8, questions, endless: true });
  for (let i = 0; i < 8; i++) assert.ok(m.addHuman(`p${i}`, `P${i}`));
  assert.equal(m.addHuman('extra', 'X'), null);
});

test('兩個 tick 之間收到多份指令，一次性按鍵不會被覆蓋', () => {
  let c = mergeCommand(null, { mx: 1, mz: 0, attack: true });
  c = mergeCommand(c, { mx: 0.5, mz: 0.5, attack: false, answer: 2 });
  c = mergeCommand(c, { mx: 0, mz: 1 });
  assert.equal(c.attack, true);
  assert.equal(c.answer, 2);
  assert.equal(c.mz, 1);
  assert.equal(mergeCommand(null, { mx: 99 }).mx, 1, '移動量要夾在 -1..1');
});

test('名字與聊天會清掉控制字元並限制長度', () => {
  assert.equal(cleanName('  小明\u0000‮  '), '小明');
  assert.equal(cleanName('一二三四五六七八九十十一'), '一二三四五六七八九十');
  assert.equal(cleanText('<b>hi</b>\n\nthere', 60), '<b>hi</b> there', '保留文字原樣（顯示時用 textContent，不會被當成 HTML）');
});
