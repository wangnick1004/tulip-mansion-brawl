/**
 * 權威式模擬核心。
 *
 * 設計原則（企劃書 6.2）：
 *  1. 與畫面完全分離——這個檔案不引用 three.js，也不碰 DOM。
 *  2. 固定 20 tick／秒的步長，所有隨機都走 Rng。
 *  3. 玩家與電腦輸出**相同格式的指令**，第二版換成網路玩家時只要換掉指令來源。
 *  4. 相同種子 + 相同指令序列 = 完全相同的結果（可重現性）。
 *
 * 第二版要搬到 Cloudflare Durable Objects 時，這個檔案原封不動搬過去即可。
 */

import { Rng } from './rng.js';
import {
  DT,
  TICK_RATE,
  MATCH_TICKS,
  PLAYER,
  BULB,
  QUIZ,
  INFECTION,
  TULIP_COLORS,
  SPIN,
  POLLEN,
  CATCHUP,
  MAX_MISTAKES,
} from './constants.js';
import {
  ARENA,
  QUIZ_STATIONS,
  SPAWN_POINTS,
  resolveCollision,
  randomWalkablePoint,
  isWalkable,
  clamp,
} from './arena.js';
import { CARDS_BY_ID, drawCardChoices, computeLoadout } from './cards.js';

/**
 * 一個 tick 的指令格式。玩家與電腦都產生這個形狀的物件。
 * @typedef {object} Command
 * @property {number} mx 移動方向 x（-1..1）
 * @property {number} mz 移動方向 z（-1..1）
 * @property {number} ax 瞄準方向 x（單位向量）
 * @property {number} az 瞄準方向 z（單位向量）
 * @property {boolean} attack 是否揮擊
 * @property {boolean} spin 是否放花瓣旋風
 * @property {boolean} shoot 是否射花粉彈
 * @property {string|null} use 要發動的主動技能 id
 * @property {boolean} interact 是否與問答台互動
 * @property {number|null} answer 答題時選的選項索引
 * @property {number|null} pick 選卡時選的索引
 */

export function emptyCommand() {
  return {
    mx: 0,
    mz: 0,
    ax: 0,
    az: 1,
    attack: false,
    spin: false,
    shoot: false,
    use: null,
    interact: false,
    answer: null,
    pick: null,
  };
}

/**
 * 建立初始狀態。
 *
 * @param {object} cfg
 * @param {number} cfg.seed 亂數種子
 * @param {Array<{id: string, name: string, isBot: boolean}>} cfg.participants
 * @param {Array<object>} cfg.questions 題庫（data/questions.json 的 questions 陣列）
 * @param {boolean} [cfg.endless] 無盡模式：沒有時間限制，隨時可以加入
 */
export function createState({ seed = 1, participants = [], questions = [], endless = false }) {
  const rng = new Rng(seed);

  const state = {
    tick: 0,
    seed,
    rng,
    endless,
    /** 目前的懸賞對象（第一名），沒有就是 null */
    bountyId: null,
    status: 'running',
    questions: new Map(questions.map((q) => [q.id, q])),
    players: [],
    bulbs: [],
    aphids: [],
    /** 飛行中的花粉彈 */
    projectiles: [],
    nextProjectileId: 1,
    stations: QUIZ_STATIONS.map((s) => ({
      id: s.id,
      tier: s.tier,
      room: s.room,
      x: s.pos[0],
      z: s.pos[1],
      /** playerId -> 冷卻到哪個 tick */
      cooldown: new Map(),
      /** 目前佔用這台的玩家 id */
      occupiedBy: null,
    })),
    nextBulbId: 1,
    /** 給畫面與 HUD 看的事件，每個 tick 清空 */
    events: [],
    /** 整局累積的答錯紀錄，結算時顯示 */
    mistakes: [],
  };

  participants.forEach((p, i) => {
    state.players.push(makePlayer(state, p, i));
  });

  // 初始球根
  for (let i = 0; i < 24; i++) spawnBulb(state);

  // 蚜蟲
  if (INFECTION.enabled) {
    for (let i = 0; i < INFECTION.aphidCount; i++) {
      const p = randomWalkablePoint(rng, 0.3);
      const dir = rng.range(0, Math.PI * 2);
      state.aphids.push({
        x: p.x,
        z: p.z,
        vx: Math.cos(dir),
        vz: Math.sin(dir),
        turnAt: rng.int(0, INFECTION.aphidTurnTicks),
        viruliferousUntil: 0,
      });
    }
  }

  return state;
}

/**
 * 建立一個全新的角色（開局，或線上房間有人加入、離開時換人）。
 * @param {{id: string, name: string, isBot?: boolean}} p
 * @param {number} i 第幾個位置：決定花色與出生點
 */
export function makePlayer(state, p, i) {
  const spawn = SPAWN_POINTS[i % SPAWN_POINTS.length];
  const questions = [...state.questions.values()];
  const basicIds = questions.filter((q) => q.difficulty === 'basic').map((q) => q.id);
  const advancedIds = questions.filter((q) => q.difficulty === 'advanced').map((q) => q.id);
  const rng = state.rng;
  return {
    id: p.id,
    name: p.name,
    isBot: !!p.isBot,
    color: TULIP_COLORS[i % TULIP_COLORS.length],
    index: i,

    x: spawn[0],
    z: spawn[1],
    ax: 0,
    az: 1,

    hp: PLAYER.baseMaxHp,
    maxHp: PLAYER.baseMaxHp,
    bulbs: 0,
    alive: true,
    respawnAt: 0,

    /** cardId -> 層數 */
    cards: {},
    loadout: computeLoadout({}),

    attackReadyAt: 0,
    spinReadyAt: 0,
    shotReadyAt: 0,
    /** cardId -> 可再次使用的 tick */
    activeReadyAt: {},
    /** cardId -> 效果結束的 tick */
    activeUntil: {},

    speedBoostUntil: 0,
    invulnUntil: PLAYER.spawnProtectTicks,
    infectedUntil: 0,

    /** 答題狀態，null 表示沒在答題 */
    quiz: null,

    /** 題目佇列，整局不重複 */
    queue: {
      basic: rng.shuffle(basicIds),
      advanced: rng.shuffle(advancedIds),
      basicAt: 0,
      advancedAt: 0,
    },

    stats: {
      kills: 0,
      deaths: 0,
      bulbsCollected: 0,
      bulbsFromQuiz: 0,
      answered: 0,
      correct: 0,
      wrong: 0,
      damageDealt: 0,
    },

    /** 電腦玩家的內部狀態，真人不使用 */
    bot: null,
  };
}

/**
 * 把某個位置換成另一個人（線上房間：真人加入時頂替電腦，離開時換回電腦）。
 * 原本身上的球根掉在原地，別人撿得到；新的人從頭開始。
 */
export function replacePlayer(state, slotIndex, who) {
  const old = state.players[slotIndex];
  if (old?.alive && old.bulbs > 0) {
    for (let i = 0; i < Math.min(old.bulbs, 30); i++) {
      const a = state.rng.range(0, Math.PI * 2);
      const r = state.rng.range(0.4, BULB.scatterRadius);
      spawnBulb(state, old.x + Math.cos(a) * r, old.z + Math.sin(a) * r, BULB.pickupDelayTicks);
    }
  }
  if (old?.quiz) {
    const st = state.stations[old.quiz.stationId];
    if (st) st.occupiedBy = null;
  }
  const p = makePlayer(state, who, old ? old.index : slotIndex);
  p.invulnUntil = state.tick + PLAYER.spawnProtectTicks;
  state.players[slotIndex] = p;
  state.events.push({ type: 'join', playerId: p.id, name: p.name, isBot: p.isBot });
  return p;
}

/* ───────────────────────── 主迴圈 ───────────────────────── */

/**
 * 推進一個 tick。
 *
 * @param {object} state
 * @param {Map<string, Command>} commands playerId -> 指令
 */
export function step(state, commands) {
  if (state.status === 'ended') return state;

  state.events = [];
  state.tick++;

  for (const p of state.players) {
    const cmd = commands.get(p.id) ?? emptyCommand();
    stepPlayer(state, p, cmd);
  }

  stepProjectiles(state);
  stepBulbSpawning(state);
  stepAphids(state);
  updateBounty(state);

  if (!state.endless && state.tick >= MATCH_TICKS) {
    state.status = 'ended';
    state.events.push({ type: 'match_end' });
  }

  return state;
}

function stepPlayer(state, p, cmd) {
  // 重生
  if (!p.alive) {
    if (state.tick >= p.respawnAt) respawn(state, p);
    return;
  }

  // 鱗莖養分：每秒回血
  if (p.loadout.regenPerSec > 0 && p.hp < p.maxHp) {
    p.hp = Math.min(p.maxHp, p.hp + p.loadout.regenPerSec * DT);
  }
  stepWilt(state, p);

  // 答題中：無敵、不能移動、只處理答題與選卡
  if (p.quiz) {
    stepQuiz(state, p, cmd);
    return;
  }

  stepMovement(state, p, cmd);
  stepActives(state, p, cmd);
  stepAttack(state, p, cmd);
  stepSpin(state, p, cmd);
  stepShoot(state, p, cmd);
  stepPickup(state, p);
  stepStationInteract(state, p, cmd);
}

/* ───────────────────────── 移動 ───────────────────────── */

function stepMovement(state, p, cmd) {
  let speed = currentSpeed(p);
  if (state.tick < p.speedBoostUntil) speed *= p.loadout.onHitSpeedMult;

  // 口針突刺：衝刺期間速度大幅提升
  const dashUntil = p.activeUntil['stylet_thrust'] ?? 0;
  if (state.tick < dashUntil) {
    speed *= CARDS_BY_ID.get('stylet_thrust').dashSpeedMult;
  }

  // 噴藥煙霧的減速
  speed *= smokeSlowFactor(state, p);

  let mx = cmd.mx;
  let mz = cmd.mz;
  const len = Math.hypot(mx, mz);
  if (len > 1e-6) {
    mx /= len;
    mz /= len;
    const nx = p.x + mx * speed * DT;
    const nz = p.z + mz * speed * DT;
    const r = currentRadius(p);
    const fixed = resolveCollision(nx, nz, r);
    p.x = clamp(fixed.x, -ARENA.halfWidth + r, ARENA.halfWidth - r);
    p.z = clamp(fixed.z, -ARENA.halfDepth + r, ARENA.halfDepth - r);
  }

  // 瞄準方向
  const alen = Math.hypot(cmd.ax, cmd.az);
  if (alen > 1e-6) {
    p.ax = cmd.ax / alen;
    p.az = cmd.az / alen;
  }
}

export function currentSpeed(p) {
  const raw = PLAYER.baseSpeed - p.bulbs * PLAYER.speedPenaltyPerBulb;
  return Math.max(PLAYER.minSpeed, raw);
}

export function currentRadius(p) {
  return Math.min(PLAYER.maxRadius, PLAYER.baseRadius + p.bulbs * PLAYER.radiusPerBulb);
}

export function currentMaxHp(p) {
  return Math.min(PLAYER.maxHpCap, PLAYER.baseMaxHp + p.bulbs * PLAYER.hpPerBulb);
}

/* ───────────────────────── 主動技能 ───────────────────────── */

function stepActives(state, p, cmd) {
  if (!cmd.use) return;
  const card = CARDS_BY_ID.get(cmd.use);
  if (!card || card.kind !== 'active') return;
  if (!p.cards[card.id]) return;

  const entry = p.loadout.actives.find((a) => a.id === card.id);
  if (!entry) return;

  const readyAt = p.activeReadyAt[card.id] ?? 0;
  if (state.tick < readyAt) return;

  p.activeReadyAt[card.id] = state.tick + entry.cooldownTicks;
  p.activeUntil[card.id] = state.tick + entry.durationTicks;

  // RT-qPCR 檢測：立刻回血、清除感染
  if (card.healRatio) p.hp = Math.min(p.maxHp, p.hp + p.maxHp * card.healRatio);
  if (card.curesInfection) p.infectedUntil = 0;

  state.events.push({ type: 'active', playerId: p.id, cardId: card.id, x: p.x, z: p.z });
}

/** 噴藥煙霧：對範圍內的**其他**玩家減速 */
function smokeSlowFactor(state, p) {
  const card = CARDS_BY_ID.get('spray_smoke');
  let factor = 1;
  for (const other of state.players) {
    if (other.id === p.id || !other.alive) continue;
    if (state.tick >= (other.activeUntil['spray_smoke'] ?? 0)) continue;
    const d = Math.hypot(other.x - p.x, other.z - p.z);
    if (d <= card.radius) factor = Math.min(factor, card.slowMult);
  }
  return factor;
}

/* ───────────────────────── 攻擊 ───────────────────────── */

function stepAttack(state, p, cmd) {
  if (!cmd.attack) return;
  if (state.tick < p.attackReadyAt) return;

  p.attackReadyAt = state.tick + PLAYER.attackCooldownTicks;

  // 輔助瞄準：扇形裡沒人但身邊有人，就轉過去打
  const aim = assistedAim(state, p);
  if (aim) {
    p.ax = aim.ax;
    p.az = aim.az;
  }

  let hitSomething = false;

  for (const t of state.players) {
    if (!canHit(state, p, t)) continue;
    applyDamage(state, p, t, PLAYER.attackDamage);
    hitSomething = true;
  }

  state.events.push({ type: 'attack', playerId: p.id, x: p.x, z: p.z, hit: hitSomething });

  if (hitSomething && p.loadout.onHitSpeedTicks > 0) {
    p.speedBoostUntil = state.tick + p.loadout.onHitSpeedTicks;
  }
}

/**
 * 攻擊者「本體邊緣」往外能打多遠。
 *
 * 畫面上的攻擊扇形就畫這個半徑：對手的身體只要碰到扇形，就打得到。
 * 判定本身再加上對手的半徑（見 canHit），兩者是同一件事的兩種說法。
 */
export function attackReach(p) {
  return PLAYER.attackRange + p.loadout.rangeBonus + currentRadius(p);
}

/** 花瓣旋風打得到的半徑（同樣是「本體邊緣往外」的算法） */
export function spinReach(p) {
  return attackReach(p) + SPIN.reachBonus;
}

/** t 現在能不能被 p 傷害（不管距離與方向） */
function isTargetable(state, p, t) {
  if (t.id === p.id || !t.alive || t.quiz) return false;
  return state.tick >= t.invulnUntil;
}

/**
 * 這一下打不打得到 t。
 *
 * 模擬核心與畫面（攻擊扇形變色、攻擊鍵發亮）共用這一個函式。
 * 先前畫面自己寫了一份近似公式（固定加 1.2），玩家長大之後就會出現
 * 「按鈕說打不到，其實打得到」。判定只能有一份，這是那次的教訓。
 */
export function canHit(state, p, t) {
  if (!isTargetable(state, p, t)) return false;

  const dx = t.x - p.x;
  const dz = t.z - p.z;
  const d = Math.hypot(dx, dz);
  if (d > attackReach(p) + currentRadius(t)) return false;

  // 扇形判定：兩者幾乎重疊時一律算打中
  if (d > 1e-6) {
    const dot = (dx / d) * p.ax + (dz / d) * p.az;
    if (dot < PLAYER.attackArcCos) return false;
  }
  return true;
}

/**
 * 揮擊時的輔助瞄準方向。
 *
 * 面向的扇形裡已經有人，就尊重玩家的瞄準（回傳 null）；
 * 沒有的話，轉向射程內最近的對手；射程內都沒人也回傳 null。
 * 畫面上的扇形用同一個函式決定要畫向哪裡。
 */
export function assistedAim(state, p) {
  // 只幫真人：電腦本來就直接朝目標出手，再加輔助會讓牠們強到打亂平衡
  // （實測擊倒數變兩倍，答題拿到的球根被打散，答題的優勢消失）
  if (!PLAYER.aimAssist || p.isBot) return null;
  for (const t of state.players) if (canHit(state, p, t)) return null;

  let best = null;
  let bestD = Infinity;
  for (const t of state.players) {
    if (!isTargetable(state, p, t)) continue;
    const d = Math.hypot(t.x - p.x, t.z - p.z);
    if (d > attackReach(p) + currentRadius(t) || d < 1e-6) continue;
    if (d < bestD) {
      bestD = d;
      best = t;
    }
  }
  if (!best) return null;
  return { ax: (best.x - p.x) / bestD, az: (best.z - p.z) / bestD };
}

/** 現在揮擊，會不會打到人（含輔助瞄準）。攻擊鍵發亮與扇形變色都用這個。 */
export function attackWouldHit(state, p) {
  const aim = assistedAim(state, p);
  const probe = aim ? { ...p, ax: aim.ax, az: aim.az } : p;
  for (const t of state.players) if (canHit(state, probe, t)) return true;
  return false;
}

/** 現在放旋風，會打到幾個人 */
export function spinTargets(state, p) {
  let n = 0;
  for (const t of state.players) {
    if (!isTargetable(state, p, t)) continue;
    if (Math.hypot(t.x - p.x, t.z - p.z) <= spinReach(p) + currentRadius(t)) n++;
  }
  return n;
}

/* ── 花瓣旋風 ── */

function stepSpin(state, p, cmd) {
  if (!cmd.spin || state.tick < p.spinReadyAt) return;

  p.spinReadyAt = state.tick + SPIN.cooldownTicks;
  // 旋風之後不能馬上接揮擊，避免同一瞬間打兩次
  p.attackReadyAt = Math.max(p.attackReadyAt, state.tick + PLAYER.attackCooldownTicks);

  const reach = spinReach(p);
  let hits = 0;
  for (const t of state.players) {
    if (!isTargetable(state, p, t)) continue;
    if (Math.hypot(t.x - p.x, t.z - p.z) > reach + currentRadius(t)) continue;
    applyDamage(state, p, t, SPIN.damage);
    hits++;
  }
  state.events.push({ type: 'spin', playerId: p.id, x: p.x, z: p.z, reach, hits });
}

/* ── 花粉彈 ── */

/**
 * 花粉彈的自動瞄準：射程內、沒有被牆擋住的對手裡，挑「最近」的一位；
 * 偏離面向太多的對手會被當成比較遠，所以大致朝前方時會打前方的人。
 * 沒有目標就回傳 null，照面向直直射出去。
 */
export function shotAim(state, p) {
  let best = null;
  let bestScore = Infinity;
  for (const t of state.players) {
    if (!isTargetable(state, p, t)) continue;
    const dx = t.x - p.x;
    const dz = t.z - p.z;
    const d = Math.hypot(dx, dz);
    if (d < 1e-6 || d > POLLEN.range + currentRadius(t)) continue;
    if (!lineClear(p.x, p.z, t.x, t.z)) continue;
    const dot = (dx / d) * p.ax + (dz / d) * p.az;
    const score = dot >= PLAYER.attackArcCos ? d : d * POLLEN.offAxisPenalty;
    if (score < bestScore) {
      bestScore = score;
      best = { ax: dx / d, az: dz / d };
    }
  }
  return best;
}

/** 兩點之間有沒有牆（每 0.4 單位取樣一次，對這個場地的牆厚度足夠） */
function lineClear(x0, z0, x1, z1) {
  const d = Math.hypot(x1 - x0, z1 - z0);
  const n = Math.ceil(d / 0.4);
  for (let i = 1; i < n; i++) {
    const t = i / n;
    if (!isWalkable(x0 + (x1 - x0) * t, z0 + (z1 - z0) * t, 0)) return false;
  }
  return true;
}

function stepShoot(state, p, cmd) {
  if (!cmd.shoot || state.tick < p.shotReadyAt) return;
  p.shotReadyAt = state.tick + POLLEN.cooldownTicks;

  const aim = shotAim(state, p);
  if (aim) {
    p.ax = aim.ax;
    p.az = aim.az;
  }
  const r = currentRadius(p);
  state.projectiles.push({
    id: state.nextProjectileId++,
    ownerId: p.id,
    x: p.x + p.ax * r,
    z: p.z + p.az * r,
    vx: p.ax * POLLEN.speed,
    vz: p.az * POLLEN.speed,
    dieAt: state.tick + Math.ceil((POLLEN.range / POLLEN.speed) * TICK_RATE),
  });
  state.events.push({ type: 'shoot', playerId: p.id, x: p.x, z: p.z, aimed: !!aim });
}

/** 推進花粉彈：分三小步移動，撞牆或打中人就消失 */
function stepProjectiles(state) {
  const SUB = 3;
  const kept = [];
  for (const b of state.projectiles) {
    const owner = state.players.find((p) => p.id === b.ownerId);
    let alive = state.tick < b.dieAt && !!owner;

    for (let s = 0; s < SUB && alive; s++) {
      b.x += (b.vx * DT) / SUB;
      b.z += (b.vz * DT) / SUB;
      if (!isWalkable(b.x, b.z, 0)) {
        alive = false;
        state.events.push({ type: 'pollen_end', x: b.x, z: b.z, hit: false });
        break;
      }
      for (const t of state.players) {
        if (!isTargetable(state, owner, t)) continue;
        if (Math.hypot(t.x - b.x, t.z - b.z) > currentRadius(t) + POLLEN.radius) continue;
        applyDamage(state, owner, t, POLLEN.damage);
        state.events.push({ type: 'pollen_end', x: b.x, z: b.z, hit: true });
        alive = false;
        break;
      }
    }
    if (alive) kept.push(b);
  }
  state.projectiles = kept;
}

function applyDamage(state, attacker, target, base) {
  let dmg = base + attacker.loadout.damageBonus;

  // 感染會降低攻擊力
  if (state.tick < attacker.infectedUntil) dmg *= INFECTION.infectedDamageMult;

  // 拔除：對低血量目標加成
  const hpRatio = target.hp / Math.max(1, target.maxHp);
  if (attacker.loadout.executeHpRatio > 0 && hpRatio <= attacker.loadout.executeHpRatio) {
    dmg *= attacker.loadout.executeDamageMult;
  }

  // 防蚜網：減傷
  const netUntil = target.activeUntil['aphid_net'] ?? 0;
  if (state.tick < netUntil) {
    dmg *= 1 - CARDS_BY_ID.get('aphid_net').damageReduction;
  }
  // 健康種球：被動減傷
  dmg *= target.loadout.damageTakenMult;
  // 懸賞：第一名比較容易被打倒
  if (target.id === state.bountyId) dmg *= CATCHUP.bountyDamageTakenMult;

  dmg = Math.max(1, Math.round(dmg));
  target.hp -= dmg;
  attacker.stats.damageDealt += dmg;

  // 多蛋白複製：吸血
  if (attacker.loadout.lifesteal > 0 && attacker.alive) {
    attacker.hp = Math.min(attacker.maxHp, attacker.hp + dmg * attacker.loadout.lifesteal);
  }

  // 碎色之花：命中時把感染傳給對手
  if (attacker.loadout.transmitsInfection && INFECTION.enabled) {
    infect(state, target);
  }

  state.events.push({
    type: 'hit',
    attackerId: attacker.id,
    targetId: target.id,
    damage: dmg,
    x: target.x,
    z: target.z,
  });

  if (target.hp <= 0) kill(state, attacker, target);
}

function kill(state, attacker, target) {
  target.alive = false;
  target.hp = 0;
  target.respawnAt = state.tick + PLAYER.respawnTicks;
  target.stats.deaths++;
  attacker.stats.kills++;

  // 懸賞：擊倒第一名的人直接拿到一部分球根
  if (target.id === state.bountyId && attacker.alive) {
    const bonus = Math.floor(target.bulbs * CATCHUP.bountyBonusRatio);
    if (bonus > 0) {
      target.bulbs -= bonus;
      attacker.bulbs += bonus;
      refreshMaxHp(attacker);
      state.events.push({ type: 'bounty', attackerId: attacker.id, targetId: target.id, amount: bonus, x: target.x, z: target.z });
    }
    state.bountyId = null;
  }

  // 掉落一部分球根（PLAYER.bulbDropRatio）
  const dropped = Math.floor(target.bulbs * PLAYER.bulbDropRatio);
  target.bulbs -= dropped;
  for (let i = 0; i < dropped; i++) {
    const a = state.rng.range(0, Math.PI * 2);
    const r = state.rng.range(0.4, BULB.scatterRadius);
    spawnBulb(state, target.x + Math.cos(a) * r, target.z + Math.sin(a) * r, BULB.pickupDelayTicks);
  }

  // 主動技能全部保留；被動升級歸零，只留一張最好的被動卡（企劃書 4.4，第九輪修改）
  target.cards = keepCardsOnDeath(target.cards);
  target.loadout = computeLoadout(target.cards);
  target.activeUntil = {};
  target.activeReadyAt = {};

  state.events.push({
    type: 'kill',
    attackerId: attacker.id,
    targetId: target.id,
    dropped,
    x: target.x,
    z: target.z,
  });
}

/**
 * 死亡後留下哪些卡：主動技能原封不動保留（辛苦答題拿到的技能鈕不會消失），
 * 被動卡只留一張最好的、層數歸 1。
 */
export function keepCardsOnDeath(cards) {
  const kept = {};
  const passives = {};
  for (const [id, n] of Object.entries(cards)) {
    if (!n) continue;
    const card = CARDS_BY_ID.get(id);
    if (!card) continue;
    if (card.kind === 'active') kept[id] = n;
    else passives[id] = n;
  }
  return { ...kept, ...keepBestCard(passives) };
}

/** 只留一張最好的卡，層數歸 1 */
export function keepBestCard(cards) {
  let bestId = null;
  let bestScore = -1;
  for (const [id, n] of Object.entries(cards)) {
    if (!n) continue;
    const card = CARDS_BY_ID.get(id);
    if (!card) continue;
    const score = (card.rarity === 'rare' ? 100 : 0) + n;
    if (score > bestScore) {
      bestScore = score;
      bestId = id;
    }
  }
  return bestId ? { [bestId]: 1 } : {};
}

function respawn(state, p) {
  const spawn = SPAWN_POINTS[p.index % SPAWN_POINTS.length];
  p.x = spawn[0];
  p.z = spawn[1];
  p.alive = true;
  p.maxHp = currentMaxHp(p);
  p.hp = p.maxHp;
  p.invulnUntil = state.tick + PLAYER.spawnProtectTicks;
  p.infectedUntil = 0;
  state.events.push({ type: 'respawn', playerId: p.id, x: p.x, z: p.z });
}

/* ───────────────────────── 球根 ───────────────────────── */

function spawnBulb(state, x, z, delayTicks = 0) {
  if (state.bulbs.length >= BULB.maxOnGround) return null;
  let px = x;
  let pz = z;
  if (px === undefined) {
    const p = randomWalkablePoint(state.rng, 0.3);
    px = p.x;
    pz = p.z;
  } else {
    const fixed = resolveCollision(px, pz, 0.3);
    px = clamp(fixed.x, -ARENA.halfWidth + 0.4, ARENA.halfWidth - 0.4);
    pz = clamp(fixed.z, -ARENA.halfDepth + 0.4, ARENA.halfDepth - 0.4);
  }
  const bulb = {
    id: state.nextBulbId++,
    x: px,
    z: pz,
    pickupAt: state.tick + delayTicks,
  };
  state.bulbs.push(bulb);
  return bulb;
}

/** 球根改變後，血量上限跟著調整（多出來的上限直接補血，減少時血不超過上限） */
function refreshMaxHp(p) {
  const newMax = currentMaxHp(p);
  if (newMax > p.maxHp) p.hp += newMax - p.maxHp;
  p.maxHp = newMax;
  p.hp = Math.min(p.hp, p.maxHp);
}

/** 凋謝：球根太多時，定期掉一顆在腳邊 */
function stepWilt(state, p) {
  if (p.bulbs <= CATCHUP.wiltAbove) return;
  // 每個人錯開，不會全場同一個 tick 一起掉
  if ((state.tick + p.index * 7) % CATCHUP.wiltEveryTicks !== 0) return;
  p.bulbs--;
  refreshMaxHp(p);
  const a = state.rng.range(0, Math.PI * 2);
  // 掉在撿取範圍外面一點，站著不動不會馬上撿回來
  const r = currentRadius(p) + BULB.pickupRadius + 0.8;
  spawnBulb(state, p.x + Math.cos(a) * r, p.z + Math.sin(a) * r, 2 * TICK_RATE);
  state.events.push({ type: 'wilt', playerId: p.id, x: p.x, z: p.z });
}

/** 懸賞對象：球根最多、而且至少 bountyMinBulbs 顆的那一位 */
function updateBounty(state) {
  let best = null;
  for (const p of state.players) {
    if (p.bulbs < CATCHUP.bountyMinBulbs) continue;
    if (!best || p.bulbs > best.bulbs) best = p;
  }
  const id = best ? best.id : null;
  if (id !== state.bountyId) {
    state.bountyId = id;
    if (id) state.events.push({ type: 'bounty_new', playerId: id });
  }
}

function stepBulbSpawning(state) {
  if (state.tick % BULB.spawnIntervalTicks !== 0) return;
  for (let i = 0; i < BULB.spawnBatch; i++) spawnBulb(state);
}

function stepPickup(state, p) {
  const r = BULB.pickupRadius + currentRadius(p);
  for (let i = state.bulbs.length - 1; i >= 0; i--) {
    const b = state.bulbs[i];
    if (state.tick < b.pickupAt) continue;
    const dx = b.x - p.x;
    const dz = b.z - p.z;
    if (dx * dx + dz * dz > r * r) continue;

    state.bulbs.splice(i, 1);
    p.bulbs++;
    p.stats.bulbsCollected++;

    // 球根只影響體型與血量上限，不給技能
    const newMax = currentMaxHp(p);
    p.hp += newMax - p.maxHp;
    p.maxHp = newMax;

    state.events.push({ type: 'pickup', playerId: p.id, bulbId: b.id });
  }
}

/* ───────────────────────── 蚜蟲與感染 ───────────────────────── */

function stepAphids(state) {
  if (!INFECTION.enabled) return;

  for (const a of state.aphids) {
    if (state.tick >= a.turnAt) {
      const dir = state.rng.range(0, Math.PI * 2);
      a.vx = Math.cos(dir);
      a.vz = Math.sin(dir);
      a.turnAt = state.tick + INFECTION.aphidTurnTicks;
    }

    const nx = a.x + a.vx * INFECTION.aphidSpeed * DT;
    const nz = a.z + a.vz * INFECTION.aphidSpeed * DT;
    // 蚜蟲會飛，不受牆阻擋，只被場地邊界反彈
    a.x = clamp(nx, -ARENA.halfWidth + 0.3, ARENA.halfWidth - 0.3);
    a.z = clamp(nz, -ARENA.halfDepth + 0.3, ARENA.halfDepth - 0.3);
    if (a.x !== nx) a.vx *= -1;
    if (a.z !== nz) a.vz *= -1;

    // 碰到角色：取得或傳播病毒
    for (const p of state.players) {
      if (!p.alive || p.quiz) continue;
      const d = Math.hypot(p.x - a.x, p.z - a.z);
      if (d > INFECTION.aphidTouchRadius + currentRadius(p)) continue;

      const netUntil = p.activeUntil['aphid_net'] ?? 0;
      const netOn = state.tick < netUntil && CARDS_BY_ID.get('aphid_net').blocksInfection;

      if (state.tick < p.infectedUntil) {
        // 從病株取得病毒——攜帶期極短，這就是非持續性傳播
        a.viruliferousUntil = state.tick + INFECTION.aphidViruliferousTicks;
      } else if (state.tick < a.viruliferousUntil && !netOn) {
        infect(state, p);
        a.viruliferousUntil = 0;
      }
    }
  }
}

function infect(state, p) {
  const wasInfected = state.tick < p.infectedUntil;
  p.infectedUntil = state.tick + INFECTION.infectedTicks;
  if (!wasInfected) {
    state.events.push({
      type: 'infected',
      playerId: p.id,
      // 白、黃品種不顯症狀：畫面不畫斑駁花紋，但減益照樣生效
      symptomatic: !INFECTION.asymptomaticColors.includes(p.color),
    });
  }
}

export function isInfected(state, p) {
  return state.tick < p.infectedUntil;
}

export function showsSymptoms(state, p) {
  return isInfected(state, p) && !INFECTION.asymptomaticColors.includes(p.color);
}

/* ───────────────────────── 問答台 ───────────────────────── */

function stepStationInteract(state, p, cmd) {
  if (!cmd.interact) return;

  for (const s of state.stations) {
    if (s.occupiedBy) continue;
    const d = Math.hypot(s.x - p.x, s.z - p.z);
    if (d > QUIZ.interactRadius + currentRadius(p)) continue;

    const cd = s.cooldown.get(p.id) ?? 0;
    if (state.tick < cd) continue;

    openQuiz(state, p, s);
    return;
  }
}

function openQuiz(state, p, station) {
  const q = nextQuestion(state, p, station.tier);
  if (!q) return; // 題目用完了

  // 選項順序隨機，避免背答案
  const order = state.rng.shuffle(q.options.map((_, i) => i));

  station.occupiedBy = p.id;
  p.quiz = {
    stationId: station.id,
    tier: station.tier,
    questionId: q.id,
    /** order[displayIndex] = 原始選項索引 */
    order,
    phase: 'answering',
    endsAt: state.tick + QUIZ.answerTicks,
    choices: null,
    lastResult: null,
  };

  state.events.push({ type: 'quiz_open', playerId: p.id, stationId: station.id, questionId: q.id });
}

function nextQuestion(state, p, tier) {
  const key = tier === 'advanced' ? 'advanced' : 'basic';
  const list = p.queue[key];
  const atKey = key === 'advanced' ? 'advancedAt' : 'basicAt';

  if (p.queue[atKey] >= list.length) {
    // 這個難度的題目用完，退而用另一個難度
    const other = key === 'advanced' ? 'basic' : 'advanced';
    const otherList = p.queue[other];
    const otherAtKey = other === 'advanced' ? 'advancedAt' : 'basicAt';
    if (p.queue[otherAtKey] >= otherList.length) {
      // 兩種都答完了（無盡模式玩很久）：重新洗牌再來一輪
      p.queue.basic = state.rng.shuffle(p.queue.basic);
      p.queue.advanced = state.rng.shuffle(p.queue.advanced);
      p.queue.basicAt = 0;
      p.queue.advancedAt = 0;
      const again = p.queue[key];
      if (again.length === 0) return null;
      return state.questions.get(again[p.queue[atKey]++]);
    }
    const id = otherList[p.queue[otherAtKey]++];
    return state.questions.get(id);
  }

  const id = list[p.queue[atKey]++];
  return state.questions.get(id);
}

function stepQuiz(state, p, cmd) {
  const quiz = p.quiz;
  const station = state.stations[quiz.stationId];

  if (quiz.phase === 'answering') {
    const timedOut = state.tick >= quiz.endsAt;
    const picked = cmd.answer;

    if (picked === null && !timedOut) return;

    const q = state.questions.get(quiz.questionId);
    // 逾時視同答錯
    const chosenOriginal = picked === null ? -1 : quiz.order[picked];
    const correct = chosenOriginal === q.answer;

    p.stats.answered++;

    if (correct) {
      p.stats.correct++;

      // 答對直接給球根：分數算的是球根，答題時又不能撿，
      // 不補這一塊的話答題反而會拖累排名（見 constants.js 的說明）。
      const reward = QUIZ.bulbReward[quiz.tier] ?? QUIZ.bulbReward.basic;
      p.bulbs += reward;
      p.stats.bulbsFromQuiz += reward;
      const newMax = currentMaxHp(p);
      p.hp += newMax - p.maxHp;
      p.maxHp = newMax;

      quiz.phase = 'picking';
      quiz.endsAt = QUIZ.pickTicks == null ? Infinity : state.tick + QUIZ.pickTicks;
      quiz.choices = drawCardChoices(state.rng, quiz.tier, QUIZ.cardChoices, p.cards);
      quiz.lastResult = { correct: true, questionId: q.id };

      state.events.push({ type: 'quiz_correct', playerId: p.id, questionId: q.id });

      // 沒有卡可抽（全滿）就直接結束
      if (quiz.choices.length === 0) closeQuiz(state, p, station, QUIZ.correctCooldownTicks);
    } else {
      p.stats.wrong++;
      if (state.mistakes.length >= MAX_MISTAKES) state.mistakes.shift();
      state.mistakes.push({
        playerId: p.id,
        questionId: q.id,
        chosen: chosenOriginal,
        timedOut,
        tick: state.tick,
      });
      state.events.push({
        type: 'quiz_wrong',
        playerId: p.id,
        questionId: q.id,
        chosen: chosenOriginal,
        timedOut,
      });
      closeQuiz(state, p, station, QUIZ.wrongCooldownTicks);
    }
    return;
  }

  if (quiz.phase === 'picking') {
    const timedOut = state.tick >= quiz.endsAt;
    let idx = cmd.pick;
    if (idx === null && timedOut) idx = 0; // 逾時自動拿第一張
    if (idx === null) return;

    const card = quiz.choices[clamp(idx, 0, quiz.choices.length - 1)];
    if (card) {
      p.cards[card.id] = (p.cards[card.id] ?? 0) + 1;
      p.loadout = computeLoadout(p.cards);
      state.events.push({ type: 'card_gained', playerId: p.id, cardId: card.id });
    }
    closeQuiz(state, p, station, QUIZ.correctCooldownTicks);
  }
}

function closeQuiz(state, p, station, cooldownTicks) {
  station.occupiedBy = null;
  station.cooldown.set(p.id, state.tick + cooldownTicks);
  p.quiz = null;
  // 離開問答台後給一點無敵時間，避免被守在門口秒殺
  p.invulnUntil = Math.max(p.invulnUntil, state.tick + Math.round(0.8 * TICK_RATE));
}

/* ───────────────────────── 結算 ───────────────────────── */

/** 以球根數排名，同分時比答對題數 */
export function leaderboard(state) {
  return state.players
    .map((p) => ({
      id: p.id,
      name: p.name,
      isBot: p.isBot,
      color: p.color,
      bulbs: p.bulbs,
      kills: p.stats.kills,
      deaths: p.stats.deaths,
      correct: p.stats.correct,
      wrong: p.stats.wrong,
      answered: p.stats.answered,
    }))
    .sort((a, b) => b.bulbs - a.bulbs || b.correct - a.correct || a.name.localeCompare(b.name));
}

/** 整局答錯的題目，供結算畫面顯示解說 */
export function mistakesFor(state, playerId) {
  return state.mistakes
    .filter((m) => m.playerId === playerId)
    .map((m) => ({ ...m, question: state.questions.get(m.questionId) }));
}

export function secondsLeft(state) {
  return Math.max(0, Math.ceil((MATCH_TICKS - state.tick) / TICK_RATE));
}
