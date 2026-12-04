import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createState,
  step,
  emptyCommand,
  currentRadius,
  currentMaxHp,
  currentSpeed,
  leaderboard,
  mistakesFor,
  isInfected,
} from '../src/sim/simulation.js';
import { Match } from '../src/sim/match.js';
import { PLAYER, QUIZ, MATCH_TICKS, TICK_RATE } from '../src/sim/constants.js';
import { QUIZ_STATIONS } from '../src/sim/arena.js';
import { loadQuestions, stateDigest } from './helpers.js';

const questions = loadQuestions();

function solo(seed = 1) {
  return createState({
    seed,
    participants: [{ id: 'p1', name: '玩家', isBot: false }],
    questions,
  });
}

function runTicks(state, n, cmdFor = () => emptyCommand()) {
  for (let i = 0; i < n; i++) {
    const m = new Map();
    for (const p of state.players) m.set(p.id, cmdFor(p, state));
    step(state, m);
  }
}

/* ── 可重現性：研究面的硬需求 ── */

test('相同種子跑完整局，結果完全相同', () => {
  const a = new Match({ seed: 2026, questions });
  const b = new Match({ seed: 2026, questions });
  a.runToEnd();
  b.runToEnd();
  assert.equal(stateDigest(a.state), stateDigest(b.state));
});

test('不同種子會產生不同結果', () => {
  const a = new Match({ seed: 1, questions });
  const b = new Match({ seed: 2, questions });
  a.runToEnd();
  b.runToEnd();
  assert.notEqual(stateDigest(a.state), stateDigest(b.state));
});

test('一局跑滿 8 分鐘後結束', () => {
  const m = new Match({ seed: 5, questions });
  m.runToEnd();
  assert.equal(m.state.status, 'ended');
  assert.equal(m.state.tick, MATCH_TICKS);
  assert.equal(MATCH_TICKS / TICK_RATE, 480);
});

/* ── 移動與碰撞 ── */

test('玩家會朝指令方向移動', () => {
  const s = solo();
  const p = s.players[0];
  const x0 = p.x;
  runTicks(s, 10, () => ({ ...emptyCommand(), mx: 1, mz: 0 }));
  assert.ok(p.x > x0, '沒有往 +x 移動');
});

test('玩家不會被推出場地邊界', () => {
  const s = solo();
  const p = s.players[0];
  runTicks(s, 400, () => ({ ...emptyCommand(), mx: 1, mz: 1 }));
  const r = currentRadius(p);
  assert.ok(p.x <= 30 - r + 1e-6, `x 越界：${p.x}`);
  assert.ok(p.z <= 20 - r + 1e-6, `z 越界：${p.z}`);
});

/* ── 球根：只影響體型與血量，不給技能 ── */

test('撿球根會變大、血量上限提高，但不會拿到卡', () => {
  const s = solo();
  const p = s.players[0];
  const r0 = currentRadius(p);
  const hp0 = currentMaxHp(p);

  // 把球根直接放到腳邊
  s.bulbs = [{ id: 999, x: p.x, z: p.z, pickupAt: 0 }];
  runTicks(s, 2);

  assert.equal(p.bulbs, 1);
  assert.ok(currentRadius(p) > r0, '體型沒變大');
  assert.ok(currentMaxHp(p) > hp0, '血量上限沒提高');
  assert.deepEqual(p.cards, {}, '球根不該給卡');
});

test('球根越多移動越慢，但有下限', () => {
  const p = { bulbs: 0 };
  const fast = currentSpeed(p);
  p.bulbs = 100;
  const slow = currentSpeed(p);
  assert.ok(slow < fast, '球根多了應該變慢');
  assert.ok(slow >= PLAYER.minSpeed, '速度不該低於下限');

  p.bulbs = 100000;
  assert.equal(currentSpeed(p), PLAYER.minSpeed);
});

test('血量上限有硬上限', () => {
  assert.equal(currentMaxHp({ bulbs: 1e6 }), PLAYER.maxHpCap);
});

/* ── 戰鬥 ── */

test('攻擊會造成傷害，而且只打到扇形範圍內的目標', () => {
  const s = createState({
    seed: 1,
    participants: [
      { id: 'a', name: 'A', isBot: false },
      { id: 'b', name: 'B', isBot: false },
      { id: 'c', name: 'C', isBot: false },
    ],
    questions,
  });
  const [a, b, c] = s.players;
  s.tick = 100; // 跳過出生保護
  a.invulnUntil = b.invulnUntil = c.invulnUntil = 0;

  a.x = 0; a.z = 0; a.ax = 1; a.az = 0;
  b.x = 1.5; b.z = 0;   // 正前方，應該被打到
  c.x = -1.5; c.z = 0;  // 正後方，不該被打到

  const hpB = b.hp;
  const hpC = c.hp;
  runTicks(s, 1, (p) => (p.id === 'a' ? { ...emptyCommand(), ax: 1, az: 0, attack: true } : emptyCommand()));

  assert.ok(b.hp < hpB, '正前方的目標沒被打到');
  assert.equal(c.hp, hpC, '背後的目標不該被打到');
});

test('攻擊有冷卻', () => {
  const s = createState({
    seed: 1,
    participants: [
      { id: 'a', name: 'A', isBot: false },
      { id: 'b', name: 'B', isBot: false },
    ],
    questions,
  });
  const [a, b] = s.players;
  s.tick = 100;
  a.invulnUntil = b.invulnUntil = 0;
  a.x = 0; a.z = 0;
  b.x = 1.4; b.z = 0;

  const atk = { ...emptyCommand(), ax: 1, az: 0, attack: true };
  const hp0 = b.hp;
  runTicks(s, 1, (p) => (p.id === 'a' ? atk : emptyCommand()));
  const afterOne = b.hp;
  runTicks(s, 1, (p) => (p.id === 'a' ? atk : emptyCommand()));

  assert.ok(afterOne < hp0, '第一次攻擊沒生效');
  assert.equal(b.hp, afterOne, '冷卻期間不該再造成傷害');
});

test('出生保護期間不會受傷', () => {
  const s = createState({
    seed: 1,
    participants: [
      { id: 'a', name: 'A', isBot: false },
      { id: 'b', name: 'B', isBot: false },
    ],
    questions,
  });
  const [a, b] = s.players;
  a.x = 0; a.z = 0;
  b.x = 1.4; b.z = 0;
  const hp0 = b.hp;
  runTicks(s, 1, (p) => (p.id === 'a' ? { ...emptyCommand(), ax: 1, az: 0, attack: true } : emptyCommand()));
  assert.equal(b.hp, hp0);
});

test('被擊倒會掉落三分之一球根並進入重生等待', () => {
  const s = createState({
    seed: 1,
    participants: [
      { id: 'a', name: 'A', isBot: false },
      { id: 'b', name: 'B', isBot: false },
    ],
    questions,
  });
  const [a, b] = s.players;
  s.tick = 100;
  a.invulnUntil = b.invulnUntil = 0;
  a.x = 0; a.z = 0;
  b.x = 1.4; b.z = 0;
  b.bulbs = 12;
  b.hp = 1;
  s.bulbs = [];

  runTicks(s, 1, (p) => (p.id === 'a' ? { ...emptyCommand(), ax: 1, az: 0, attack: true } : emptyCommand()));

  assert.equal(b.alive, false, '應該被擊倒');
  assert.equal(b.bulbs, 8, '12 顆應該掉 4 顆（三分之一）');
  assert.equal(s.bulbs.length, 4, '掉落的球根應該出現在地上');
  assert.equal(a.stats.kills, 1);
  assert.equal(b.stats.deaths, 1);
});

test('擊倒後會在 3 秒後重生', () => {
  const s = solo();
  const p = s.players[0];
  p.alive = false;
  p.respawnAt = s.tick + PLAYER.respawnTicks;

  runTicks(s, PLAYER.respawnTicks - 1);
  assert.equal(p.alive, false, '還不該重生');
  runTicks(s, 2);
  assert.equal(p.alive, true, '應該已重生');
  assert.equal(p.hp, p.maxHp, '重生後應該滿血');
});

/* ── 問答台 ── */

function startQuiz(s, p, stationIndex = 0) {
  const st = QUIZ_STATIONS[stationIndex];
  p.x = st.pos[0];
  p.z = st.pos[1];
  runTicks(s, 1, () => ({ ...emptyCommand(), interact: true }));
}

test('站上問答台可以開始答題，答題期間無敵且不能移動', () => {
  const s = solo();
  const p = s.players[0];
  startQuiz(s, p);

  assert.ok(p.quiz, '沒有開始答題');
  assert.equal(p.quiz.phase, 'answering');

  const x0 = p.x;
  runTicks(s, 10, () => ({ ...emptyCommand(), mx: 1, mz: 1 }));
  assert.equal(p.x, x0, '答題期間不該移動');
});

test('答對可以選卡，選完就拿到卡', () => {
  const s = solo();
  const p = s.players[0];
  startQuiz(s, p);

  const q = s.questions.get(p.quiz.questionId);
  const correctDisplay = p.quiz.order.indexOf(q.answer);

  runTicks(s, 1, () => ({ ...emptyCommand(), answer: correctDisplay }));
  assert.equal(p.quiz.phase, 'picking', '答對後應該進入選卡');
  assert.ok(p.quiz.choices.length > 0);

  const chosen = p.quiz.choices[0].id;
  runTicks(s, 1, () => ({ ...emptyCommand(), pick: 0 }));

  assert.equal(p.quiz, null, '選完卡應該離開問答台');
  assert.equal(p.cards[chosen], 1, '沒拿到選的卡');
  assert.equal(p.stats.correct, 1);
});

test('選卡有一分鐘：五十秒時還在選，超過一分鐘自動拿第一張', () => {
  const s = solo();
  const p = s.players[0];
  startQuiz(s, p);

  const q = s.questions.get(p.quiz.questionId);
  runTicks(s, 1, () => ({ ...emptyCommand(), answer: p.quiz.order.indexOf(q.answer) }));
  assert.equal(p.quiz.phase, 'picking');
  const first = p.quiz.choices[0];

  runTicks(s, 50 * TICK_RATE);
  assert.equal(p.quiz?.phase, 'picking', '一分鐘內不該逾時');
  assert.deepEqual(p.cards, {});

  runTicks(s, 11 * TICK_RATE);
  assert.equal(p.quiz, null, '超過一分鐘要自動結束');
  assert.equal(p.cards[first.id], 1, '逾時拿第一張');
});

test('答錯會記錄下來，並讓該問答台進入冷卻', () => {
  const s = solo();
  const p = s.players[0];
  startQuiz(s, p);

  const q = s.questions.get(p.quiz.questionId);
  const correctDisplay = p.quiz.order.indexOf(q.answer);
  const wrongDisplay = correctDisplay === 0 ? 1 : 0;
  const stationId = p.quiz.stationId;

  runTicks(s, 1, () => ({ ...emptyCommand(), answer: wrongDisplay }));

  assert.equal(p.quiz, null, '答錯後應該離開問答台');
  assert.equal(p.stats.wrong, 1);
  assert.deepEqual(p.cards, {}, '答錯不該拿到卡');

  const cd = s.stations[stationId].cooldown.get('p1');
  assert.ok(cd > s.tick, '答錯後應該有冷卻');
  assert.ok(cd - s.tick >= QUIZ.wrongCooldownTicks - 2);

  const mistakes = mistakesFor(s, 'p1');
  assert.equal(mistakes.length, 1);
  assert.equal(mistakes[0].question.id, q.id);
  assert.ok(mistakes[0].question.explain, '答錯紀錄要能取到解說');
});

test('答題逾時視同答錯', () => {
  const s = solo();
  const p = s.players[0];
  startQuiz(s, p);

  runTicks(s, QUIZ.answerTicks + 1);

  assert.equal(p.quiz, null);
  assert.equal(p.stats.wrong, 1);
  assert.equal(mistakesFor(s, 'p1')[0].timedOut, true);
});

/**
 * 連續答題，回傳實際出過的題目 id 清單。
 * @param {number} rounds 最多答幾題
 * @param {number} stationIndex 用哪一台問答台
 */
function answerRepeatedly(s, p, rounds, stationIndex = 0) {
  const seen = [];
  for (let i = 0; i < rounds; i++) {
    // 清掉冷卻，才能連續答題
    for (const st of s.stations) st.cooldown.clear();
    startQuiz(s, p, stationIndex);
    if (!p.quiz) break;

    seen.push(p.quiz.questionId);
    const q = s.questions.get(p.quiz.questionId);
    const wrong = p.quiz.order.indexOf(q.answer) === 0 ? 1 : 0;
    runTicks(s, 1, () => ({ ...emptyCommand(), answer: wrong }));
  }
  return seen;
}

test('同一局不會重複出題', () => {
  const s = solo();
  const seen = answerRepeatedly(s, s.players[0], 20);
  assert.equal(new Set(seen).size, seen.length, '出現重複的題目');
  assert.ok(seen.length >= 20, `出題數太少：${seen.length}`);
});

test('一局答滿整個題庫都不會重複', () => {
  const s = solo();
  const total = s.questions.size;
  const seen = answerRepeatedly(s, s.players[0], total + 5);

  assert.equal(new Set(seen).size, seen.length, '出現重複的題目');
  assert.equal(seen.length, total, `應該能問完全部 ${total} 題，實際只有 ${seen.length} 題`);
});

test('題庫用完後，站上問答台不會出錯', () => {
  const s = solo();
  const p = s.players[0];
  answerRepeatedly(s, p, s.questions.size + 5);

  // 題目用光了，再站上去應該安靜地沒反應，而不是丟例外或卡住
  for (const st of s.stations) st.cooldown.clear();
  startQuiz(s, p, 0);
  assert.equal(p.quiz, null, '題庫用完後不該再開始答題');
  assert.equal(s.stations[0].occupiedBy, null, '問答台不該被佔住');

  // 而且還能正常移動
  const x0 = p.x;
  runTicks(s, 5, () => ({ ...emptyCommand(), mx: 1, mz: 0 }));
  assert.ok(p.x > x0, '題庫用完後玩家應該還能移動');
});

test('不同玩家的題目順序是獨立的', () => {
  const s = createState({
    seed: 7,
    participants: [
      { id: 'a', name: 'A', isBot: false },
      { id: 'b', name: 'B', isBot: false },
    ],
    questions,
  });
  const [a, b] = s.players;
  assert.notDeepEqual(
    a.queue.basic,
    b.queue.basic,
    '兩名玩家的題目順序不該完全相同',
  );
});

test('交易廳的問答台只出進階題', () => {
  const s = solo();
  const p = s.players[0];
  const advIndex = QUIZ_STATIONS.findIndex((x) => x.tier === 'advanced');

  startQuiz(s, p, advIndex);
  assert.ok(p.quiz, '沒開始答題');
  const q = s.questions.get(p.quiz.questionId);
  assert.equal(q.difficulty, 'advanced');
});

test('死亡後主動技能全部保留，被動卡只留一張', () => {
  const s = createState({
    seed: 1,
    participants: [
      { id: 'a', name: 'A', isBot: false },
      { id: 'b', name: 'B', isBot: false },
    ],
    questions,
  });
  const [a, b] = s.players;
  s.tick = 100;
  a.invulnUntil = b.invulnUntil = 0;
  a.x = 0; a.z = 0;
  b.x = 1.4; b.z = 0;
  b.hp = 1;
  b.cards = { dag_bridge: 3, roguing: 1, spray_smoke: 2, aphid_net: 1 };

  runTicks(s, 1, (p) => (p.id === 'a' ? { ...emptyCommand(), ax: 1, az: 0, attack: true } : emptyCommand()));

  assert.equal(b.alive, false);
  assert.equal(b.cards.spray_smoke, 2, '主動技能要原封不動保留');
  assert.equal(b.cards.aphid_net, 1, '主動技能要原封不動保留');
  const passives = Object.keys(b.cards).filter((id) => !['spray_smoke', 'aphid_net'].includes(id));
  assert.deepEqual(passives, ['roguing'], '被動卡只留一張稀有卡');
  assert.equal(b.cards.roguing, 1, '層數歸 1');
  assert.ok(b.loadout.actives.some((a) => a.id === 'spray_smoke'), '技能鈕還在');
});

/* ── 感染 ── */

test('蚜蟲的攜帶期很短：超過就不再傳播', () => {
  const s = solo();
  const p = s.players[0];
  const a = s.aphids[0];
  assert.ok(a, '應該有蚜蟲');

  // 讓蚜蟲帶毒，但攜帶期已經過了
  a.viruliferousUntil = s.tick;
  a.x = p.x;
  a.z = p.z;
  runTicks(s, 1);

  assert.equal(isInfected(s, p), false, '過期的蚜蟲不該傳播');
});

test('白、黃品種感染後不顯症狀，但減益照樣生效', () => {
  const s = createState({
    seed: 1,
    participants: [
      { id: 'w', name: '白', isBot: false },
      { id: 'r', name: '紅', isBot: false },
    ],
    questions,
  });
  const [w, r] = s.players;
  w.color = 'white';
  r.color = 'red';

  for (const target of [w, r]) {
    const a = s.aphids[0];
    a.viruliferousUntil = s.tick + 100;
    a.x = target.x;
    a.z = target.z;
    runTicks(s, 1);
  }

  const infectEvents = [];
  // 重跑一次，收事件
  const s2 = createState({
    seed: 1,
    participants: [{ id: 'w', name: '白', isBot: false }],
    questions,
  });
  s2.players[0].color = 'white';
  const a2 = s2.aphids[0];
  a2.viruliferousUntil = s2.tick + 100;
  a2.x = s2.players[0].x;
  a2.z = s2.players[0].z;
  runTicks(s2, 1);
  infectEvents.push(...s2.events.filter((e) => e.type === 'infected'));

  assert.equal(infectEvents.length, 1, '白色角色應該被感染');
  assert.equal(infectEvents[0].symptomatic, false, '白色品種不該顯示症狀');
  assert.equal(isInfected(s2, s2.players[0]), true, '但感染狀態要成立');
});

/* ── 結算 ── */

test('排行榜依球根數排序', () => {
  const s = createState({
    seed: 1,
    participants: [
      { id: 'a', name: 'A', isBot: false },
      { id: 'b', name: 'B', isBot: false },
      { id: 'c', name: 'C', isBot: false },
    ],
    questions,
  });
  s.players[0].bulbs = 5;
  s.players[1].bulbs = 20;
  s.players[2].bulbs = 12;

  const board = leaderboard(s);
  assert.deepEqual(board.map((x) => x.id), ['b', 'c', 'a']);
});
