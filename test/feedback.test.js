/**
 * 畫面提示與模擬判定必須一致。
 *
 * 攻擊扇形變色、攻擊鍵發亮、「為什麼不能答題」的提示，都是在**預測**模擬核心
 * 會怎麼判定。預測與判定只要有一點不同，玩家就會被畫面騙：
 * 按鈕說打得到卻打不到，或說打不到其實打得到。
 *
 * 先前畫面自己寫了一份近似公式（距離固定加 1.2），玩家長大之後就和判定對不上。
 * 這些測試確保兩邊用的是同一份規則。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createState,
  step,
  emptyCommand,
  currentRadius,
  attackReach,
  canHit,
  spinReach,
} from '../src/sim/simulation.js';
import { PLAYER, QUIZ, TICK_RATE, POLLEN } from '../src/sim/constants.js';
import { hasTargetInArc } from '../src/render/effects.js';
import { interactBlockReason } from '../src/render/hud.js';
import { loadQuestions } from './helpers.js';

const questions = loadQuestions();
const X0 = -11;

function duel(seed = 1) {
  const state = createState({
    seed,
    participants: [
      { id: 'a', name: '甲', isBot: false },
      { id: 'b', name: '乙', isBot: false },
    ],
    questions,
  });
  const [a, b] = state.players;
  // 跳過出生保護
  state.tick = PLAYER.spawnProtectTicks + 1;
  // 一段沒有牆的走廊（z = 10，x 從 -12 到 -1 都能走），碰撞不會把人推開
  a.x = X0;
  a.z = 10;
  a.ax = 1;
  a.az = 0;
  b.z = 10;
  return { state, a, b };
}

/** 讓 a 攻擊一次，回傳 b 有沒有掉血 */
function swingLands(state, a, b) {
  const before = b.hp;
  const cmds = new Map(state.players.map((p) => [p.id, emptyCommand()]));
  const cmd = cmds.get(a.id);
  cmd.attack = true;
  cmd.ax = a.ax;
  cmd.az = a.az;
  step(state, cmds);
  return b.hp < before;
}

test('攻擊鍵發亮的判斷與實際命中完全一致（含長大後的角色）', () => {
  for (const bulbs of [0, 20, 60, 120]) {
    for (const gap of [-0.3, -0.05, 0.05, 0.3]) {
      const { state, a, b } = duel();
      a.bulbs = bulbs;
      b.bulbs = bulbs;
      b.x = X0 + attackReach(a) + currentRadius(b) + gap;

      const predicted = hasTargetInArc(state, a);
      const actual = swingLands(state, a, b);
      assert.equal(
        predicted,
        actual,
        `球根 ${bulbs}、邊界差 ${gap}：畫面預測 ${predicted}，實際 ${actual}`,
      );
    }
  }
});

test('長大的角色在舊公式說「打不到」的距離其實打得到', () => {
  const { state, a, b } = duel();
  a.bulbs = 80;
  b.bulbs = 80;
  // 舊公式的上限是 attackRange + rangeBonus + 1.2
  const oldLimit = PLAYER.attackRange + a.loadout.rangeBonus + 1.2;
  b.x = X0 + oldLimit + 0.5;

  assert.ok(canHit(state, a, b), '兩個大角色的身體已經碰到，應該打得到');
  assert.ok(hasTargetInArc(state, a));
});

test('輔助瞄準：背後射程內的對手，揮擊會自動轉身打到', () => {
  const { state, a, b } = duel();
  b.x = X0 - 1.5; // 在背後
  assert.equal(canHit(state, a, b), false, '照原本的面向打不到');
  assert.equal(hasTargetInArc(state, a), true, '攻擊鍵應該發亮');
  assert.equal(swingLands(state, a, b), true);
  assert.ok(a.ax < 0, '打完應該面向對手');
});

test('輔助瞄準不會打到射程外的人', () => {
  const { state, a, b } = duel();
  b.x = X0 - (attackReach(a) + currentRadius(b) + 0.3);
  assert.equal(hasTargetInArc(state, a), false);
  assert.equal(swingLands(state, a, b), false);
});

test('扇形裡已經有人時，尊重玩家的瞄準，不會被拉去打別人', () => {
  const { state, a, b } = duel();
  b.x = X0 + 1.6; // 正前方
  const c = { ...b, id: 'c', x: X0 - 1.2, hp: 100, quiz: null }; // 背後、比較近
  state.players.push(c);
  const before = c.hp;
  assert.equal(swingLands(state, a, b), true);
  assert.equal(c.hp, before, '背後的人不該被打到');
  assert.equal(a.ax, 1);
});

function act(state, a, patch) {
  const cmds = new Map(state.players.map((p) => [p.id, emptyCommand()]));
  Object.assign(cmds.get(a.id), { ax: a.ax, az: a.az }, patch);
  step(state, cmds);
}

test('花瓣旋風：打到身邊一整圈，冷卻中不能再放', () => {
  const { state, a, b } = duel();
  b.x = X0 - (spinReach(a) + currentRadius(b) - 0.1); // 背後、揮擊打不到的距離
  const before = b.hp;
  act(state, a, { spin: true });
  assert.ok(b.hp < before, '旋風應該打到背後的人');
  const after = b.hp;
  state.tick = b.invulnUntil; // 排除其他保護
  act(state, a, { spin: true });
  assert.equal(b.hp, after, '冷卻中不該再打一次');
});

test('花粉彈：自動瞄準遠處的對手並命中', () => {
  const { state, a, b } = duel();
  a.ax = 0;
  a.az = 1; // 面向別處
  b.x = X0 + 8;
  const before = b.hp;
  act(state, a, { shoot: true });
  assert.equal(state.projectiles.length, 1);
  for (let i = 0; i < 20 && state.projectiles.length; i++) act(state, a, {});
  assert.ok(b.hp < before, '花粉彈應該飛過去打中');
  assert.equal(state.projectiles.length, 0);
});

test('花粉彈會被牆擋住，飛到射程就消失', () => {
  const { state, a } = duel();
  state.players[1].x = 100; // 移開對手
  state.players[1].alive = false;
  a.ax = 0;
  a.az = -1; // 朝北，走廊外是牆
  act(state, a, { shoot: true });
  const maxTicks = Math.ceil((POLLEN.range / POLLEN.speed) * TICK_RATE) + 2;
  for (let i = 0; i < maxTicks; i++) act(state, a, {});
  assert.equal(state.projectiles.length, 0);
});

test('答題提示：沒有問答台、被佔用、冷卻中都會說明原因', () => {
  const state = createState({
    seed: 3,
    participants: [
      { id: 'me', name: '你', isBot: false },
      { id: 'bot', name: '電腦 1', isBot: true },
    ],
    questions,
  });
  const me = state.players[0];
  const st = state.stations[0];

  me.x = st.x + 30;
  me.z = st.z;
  assert.match(interactBlockReason(state, me), /問答台/);

  me.x = st.x + 0.5;
  me.z = st.z;
  assert.equal(interactBlockReason(state, me), null, '可用時不該有提示');

  st.occupiedBy = 'bot';
  assert.match(interactBlockReason(state, me), /電腦 1 正在這台答題/);

  st.occupiedBy = null;
  st.cooldown.set(me.id, state.tick + 5 * TICK_RATE);
  assert.match(interactBlockReason(state, me), /5 秒/);
});

test('答題提示說「可以」時，模擬核心真的會開題', () => {
  const state = createState({
    seed: 4,
    participants: [{ id: 'me', name: '你', isBot: false }],
    questions,
  });
  const me = state.players[0];
  const st = state.stations[1];
  // 剛好在互動範圍的邊緣內側
  me.x = st.x + QUIZ.interactRadius + currentRadius(me) - 0.01;
  me.z = st.z;
  assert.equal(interactBlockReason(state, me), null);

  const cmd = emptyCommand();
  cmd.interact = true;
  step(state, new Map([[me.id, cmd]]));
  assert.ok(me.quiz, '提示說可以，就必須真的開得了題');
});
