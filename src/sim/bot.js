/**
 * 電腦玩家。
 *
 * 關鍵設計：電腦輸出的是**和真人完全相同的指令物件**，所以模擬核心
 * 分不出誰是電腦。第二版改成線上多人時，只要把某些 id 的指令來源
 * 從這裡換成網路封包即可，核心完全不用改。
 *
 * 電腦不讀題，而是依難度設定的機率答對（constants.js 的 BOT.correctChance）。
 * 這是教學設計的選擇：讓認真答題的真人能明顯勝出。
 */

import {
  emptyCommand,
  currentRadius,
  isInfected,
  attackReach,
  spinTargets,
  shotAim,
} from './simulation.js';
import { BOT, QUIZ, TICK_RATE, POLLEN } from './constants.js';
import { CARDS_BY_ID } from './cards.js';
import { QUIZ_STATIONS } from './arena.js';

/** 初始化電腦的內部狀態（存在 player.bot 上） */
export function initBot(rng) {
  return {
    mode: 'gather', // gather | chase | flee | quiz
    targetId: null,
    targetBulbId: null,
    stationId: null,
    retargetAt: 0,
    quizUrgeAt: rng.int(2 * TICK_RATE, BOT.quizUrgeTicks),
    thinkUntil: 0,
    plannedAnswer: null,
    wanderX: 0,
    wanderZ: 0,

    // 卡牆偵測（見 applyUnstick）
    lastX: null,
    lastZ: null,
    stuckTicks: 0,
    strafeUntil: 0,
    strafeSign: 1,
  };
}

/**
 * 卡牆脫困。
 *
 * 電腦目前用的是直線導向，沒有真正的尋路，所以一定會卡在牆角與門框。
 * 這裡用最簡單的方式處理：偵測到「想移動卻沒移動」就沿牆側移一段時間，
 * 通常幾次側移就能滑進門洞。
 *
 * 第二版若要做更聰明的移動，這裡應該換成導航網格（navmesh）或流場。
 */
function applyUnstick(state, p, bot, cmd) {
  const wantsMove = Math.hypot(cmd.mx, cmd.mz) > 0.01;
  const moved =
    bot.lastX === null ? 1 : Math.hypot(p.x - bot.lastX, p.z - bot.lastZ);
  bot.lastX = p.x;
  bot.lastZ = p.z;

  // 側移中：把移動方向旋轉 90 度，並保留一點原方向，沿著牆滑行
  if (state.tick < bot.strafeUntil) {
    const mx = cmd.mx;
    const mz = cmd.mz;
    const s = bot.strafeSign;
    cmd.mx = -mz * s * 0.9 + mx * 0.4;
    cmd.mz = mx * s * 0.9 + mz * 0.4;
    return;
  }

  if (wantsMove && moved < 0.05) {
    bot.stuckTicks++;
    if (bot.stuckTicks > 5) {
      bot.strafeUntil = state.tick + 20;
      bot.strafeSign = state.rng.chance(0.5) ? 1 : -1;
      bot.stuckTicks = 0;
    }
  } else {
    bot.stuckTicks = 0;
  }
}

/**
 * 產生這個 tick 的指令。
 *
 * @param {object} state
 * @param {object} p 電腦玩家
 * @returns {import('./simulation.js').Command}
 */
export function botCommand(state, p) {
  const cmd = emptyCommand();
  if (!p.alive) return cmd;
  if (!p.bot) p.bot = initBot(state.rng);
  const bot = p.bot;

  // ── 答題中 ──
  if (p.quiz) return botQuizCommand(state, p, cmd);

  // ── 定期重新評估目標 ──
  if (state.tick >= bot.retargetAt) {
    bot.retargetAt = state.tick + BOT.retargetTicks;
    decideMode(state, p, bot);
  }

  switch (bot.mode) {
    case 'quiz':
      moveToStation(state, p, bot, cmd);
      break;
    case 'chase':
      chaseTarget(state, p, bot, cmd);
      break;
    case 'flee':
      fleeFromThreat(state, p, bot, cmd);
      break;
    default:
      gatherBulbs(state, p, bot, cmd);
  }

  applyUnstick(state, p, bot, cmd);
  return cmd;
}

/* ───────────────────────── 決策 ───────────────────────── */

function decideMode(state, p, bot) {
  const hpRatio = p.hp / Math.max(1, p.maxHp);

  // 血量低就逃
  if (hpRatio < BOT.fleeHpRatio) {
    bot.mode = 'flee';
    return;
  }

  // 時間到了就去答題（技能只能靠答題拿，電腦也知道這件事）
  // p.noQuiz 是平衡測試用的開關：讓一部分電腦完全不答題，當作對照組
  if (!p.noQuiz && state.tick >= bot.quizUrgeAt) {
    const station = nearestAvailableStation(state, p);
    if (station) {
      bot.mode = 'quiz';
      bot.stationId = station.id;
      return;
    }
  }

  // 找比自己弱的目標追擊
  const prey = findPrey(state, p);
  if (prey) {
    bot.mode = 'chase';
    bot.targetId = prey.id;
    return;
  }

  bot.mode = 'gather';
}

function findPrey(state, p) {
  let best = null;
  let bestScore = -Infinity;

  for (const t of state.players) {
    if (t.id === p.id || !t.alive || t.quiz) continue;
    if (state.tick < t.invulnUntil) continue;
    // 隱性帶原：隱身中的對手，電腦看不到
    if (state.tick < (t.activeUntil['latent_carrier'] ?? 0)) continue;

    const d = Math.hypot(t.x - p.x, t.z - p.z);
    if (d > BOT.chaseRange) continue;

    // 偏好血量低、距離近、球根多的目標
    const hpRatio = t.hp / Math.max(1, t.maxHp);
    const score = (1 - hpRatio) * 10 + t.bulbs * 0.05 - d * 0.3;
    if (score > bestScore) {
      bestScore = score;
      best = t;
    }
  }
  return best;
}

function nearestAvailableStation(state, p) {
  let best = null;
  let bestD = Infinity;
  for (const s of state.stations) {
    if (s.occupiedBy) continue;
    const cd = s.cooldown.get(p.id) ?? 0;
    if (state.tick < cd) continue;
    const d = Math.hypot(s.x - p.x, s.z - p.z);
    if (d < bestD) {
      bestD = d;
      best = s;
    }
  }
  return best;
}

/* ───────────────────────── 行為 ───────────────────────── */

function moveToStation(state, p, bot, cmd) {
  const s = state.stations[bot.stationId];
  if (!s || s.occupiedBy) {
    bot.mode = 'gather';
    return cmd;
  }

  const dx = s.x - p.x;
  const dz = s.z - p.z;
  const d = Math.hypot(dx, dz);

  if (d <= QUIZ.interactRadius + currentRadius(p) - 0.1) {
    cmd.interact = true;
    return cmd;
  }

  steerTowards(cmd, dx, dz, d);
  return cmd;
}

function chaseTarget(state, p, bot, cmd) {
  const t = state.players.find((x) => x.id === bot.targetId);
  if (!t || !t.alive || t.quiz) {
    bot.mode = 'gather';
    return cmd;
  }

  const dx = t.x - p.x;
  const dz = t.z - p.z;
  const d = Math.hypot(dx, dz);

  steerTowards(cmd, dx, dz, d);
  cmd.ax = d > 1e-6 ? dx / d : 0;
  cmd.az = d > 1e-6 ? dz / d : 1;

  const range = attackReach(p) + currentRadius(t);
  if (d <= range) {
    cmd.attack = true;
    // 停下來打，不要穿過去
    cmd.mx *= 0.2;
    cmd.mz *= 0.2;
  }

  // 身邊有兩個人以上才放花瓣旋風（每次能放就放會讓戰鬥太密集，答題的優勢會被打散）
  if (state.tick >= p.spinReadyAt && spinTargets(state, p) >= 2) {
    cmd.spin = true;
  }

  // 距離稍遠時用口針突刺拉近，同時用花粉彈消耗
  if (d > range && d < range + 5) {
    cmd.use = pickActive(state, p, ['stylet_thrust']);
  }
  if (d > range && d < POLLEN.range && state.tick >= p.shotReadyAt && shotAim(state, p)) {
    cmd.shoot = true;
  }

  return cmd;
}

function fleeFromThreat(state, p, bot, cmd) {
  // 往離最近威脅相反的方向跑
  let tx = 0;
  let tz = 0;
  let found = false;

  for (const t of state.players) {
    if (t.id === p.id || !t.alive) continue;
    const dx = p.x - t.x;
    const dz = p.z - t.z;
    const d = Math.hypot(dx, dz);
    if (d > 14 || d < 1e-6) continue;
    tx += dx / d / d;
    tz += dz / d / d;
    found = true;
  }

  if (!found) {
    bot.mode = 'gather';
    return cmd;
  }

  const len = Math.hypot(tx, tz);
  steerTowards(cmd, tx, tz, len);

  // 逃跑時優先開防蚜網，其次隱性帶原
  cmd.use = pickActive(state, p, ['rt_qpcr', 'aphid_net', 'latent_carrier']);
  return cmd;
}

function gatherBulbs(state, p, bot, cmd) {
  let best = null;
  let bestD = Infinity;
  for (const b of state.bulbs) {
    if (state.tick < b.pickupAt) continue;
    const d = Math.hypot(b.x - p.x, b.z - p.z);
    if (d < bestD) {
      bestD = d;
      best = b;
    }
  }

  if (best) {
    steerTowards(cmd, best.x - p.x, best.z - p.z, bestD);
    return cmd;
  }

  // 沒球根可撿就隨機遊蕩
  if (state.tick % 40 === 0 || (bot.wanderX === 0 && bot.wanderZ === 0)) {
    const a = state.rng.range(0, Math.PI * 2);
    bot.wanderX = Math.cos(a);
    bot.wanderZ = Math.sin(a);
  }
  cmd.mx = bot.wanderX;
  cmd.mz = bot.wanderZ;
  cmd.ax = bot.wanderX;
  cmd.az = bot.wanderZ;
  return cmd;
}

function steerTowards(cmd, dx, dz, d) {
  if (d < 1e-6) return;
  cmd.mx = dx / d;
  cmd.mz = dz / d;
  cmd.ax = cmd.mx;
  cmd.az = cmd.mz;
}

/** 從清單中挑一個已擁有且冷卻好的主動技能 */
function pickActive(state, p, ids) {
  for (const id of ids) {
    if (!p.cards[id]) continue;
    const readyAt = p.activeReadyAt[id] ?? 0;
    if (state.tick >= readyAt) return id;
  }
  return null;
}

/* ───────────────────────── 答題 ───────────────────────── */

function botQuizCommand(state, p, cmd) {
  const bot = p.bot;
  const quiz = p.quiz;

  if (quiz.phase === 'answering') {
    // 第一次進來先決定要花多久「思考」，以及這次會不會答對
    if (bot.plannedAnswer === null) {
      bot.thinkUntil =
        state.tick + state.rng.int(BOT.thinkTicksMin, BOT.thinkTicksMax);

      const q = state.questions.get(quiz.questionId);
      const pCorrect = BOT.correctChance[quiz.tier === 'advanced' ? 'advanced' : 'basic'];
      const willBeCorrect = state.rng.chance(pCorrect);

      // 把「原始答案索引」換算成「顯示索引」
      const correctDisplay = quiz.order.indexOf(q.answer);
      if (willBeCorrect) {
        bot.plannedAnswer = correctDisplay;
      } else {
        const wrong = quiz.order.map((_, i) => i).filter((i) => i !== correctDisplay);
        bot.plannedAnswer = state.rng.pick(wrong);
      }
    }

    if (state.tick >= bot.thinkUntil) {
      cmd.answer = bot.plannedAnswer;
      bot.plannedAnswer = null;
    }
    return cmd;
  }

  if (quiz.phase === 'picking') {
    // 選卡也要一點時間，看起來比較自然
    if (bot.thinkUntil <= state.tick) {
      cmd.pick = chooseCard(state, p, quiz.choices);
      bot.quizUrgeAt = state.tick + BOT.quizUrgeTicks;
    }
    return cmd;
  }

  return cmd;
}

/** 電腦的選卡偏好：稀有優先，其次補滿已有的層數 */
function chooseCard(state, p, choices) {
  if (!choices || choices.length === 0) return 0;
  let bestIdx = 0;
  let bestScore = -Infinity;
  choices.forEach((c, i) => {
    const card = CARDS_BY_ID.get(c.id);
    const have = p.cards[c.id] ?? 0;
    const score =
      (card.rarity === 'rare' ? 10 : 0) + have * 2 + state.rng.range(0, 3);
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  });
  return bestIdx;
}
