/**
 * 線上連線的訊息格式：伺服器（Cloudflare Durable Object）與瀏覽器共用這一份。
 *
 * 架構：權威式伺服器。模擬核心只在伺服器上跑，瀏覽器只送「指令」、收「快照」。
 * 這樣作弊改不了分數，而且模擬核心原封不動搬上伺服器（企劃書 6.2 的設計目的）。
 *
 * 快照每個 tick（每秒 20 次）送一次，盡量精簡：
 *  - 座標四捨五入到小數兩位
 *  - 地上的球根只在有變動時才送
 *  - 答題內容、問答台冷卻只送給本人
 */

import { createState, makePlayer } from '../sim/simulation.js';
import { CARDS_BY_ID, computeLoadout } from '../sim/cards.js';

const r2 = (v) => Math.round(v * 100) / 100;

/** 伺服器：所有人共用的那一部分快照 */
export function encodeShared(state, events, withBulbs) {
  const msg = {
    t: 's',
    k: state.tick,
    bo: state.bountyId,
    p: state.players.map(encodePlayer),
    a: state.aphids.map((a) => [r2(a.x), r2(a.z), r2(a.vx), r2(a.vz), Math.max(0, a.viruliferousUntil - state.tick)]),
    j: state.projectiles.map((b) => [b.id, r2(b.x), r2(b.z), r2(b.vx), r2(b.vz), b.ownerId]),
    o: state.stations.map((s) => s.occupiedBy),
    e: events,
  };
  if (withBulbs) msg.bu = state.bulbs.map((b) => [b.id, r2(b.x), r2(b.z), Math.max(0, b.pickupAt - state.tick)]);
  return msg;
}

/** 伺服器：只給某一位玩家的部分（自己的答題畫面、問答台冷卻） */
export function encodePrivate(state, playerId) {
  const p = state.players.find((x) => x.id === playerId);
  const q = p?.quiz;
  return {
    q: q
      ? {
          stationId: q.stationId,
          tier: q.tier,
          questionId: q.questionId,
          order: q.order,
          phase: q.phase,
          endsAt: q.endsAt === Infinity ? null : q.endsAt,
          choices: q.choices ? q.choices.map((c) => c.id) : null,
        }
      : null,
    cd: state.stations.map((s) => Math.max(0, (s.cooldown.get(playerId) ?? 0) - state.tick)),
  };
}

function encodePlayer(p) {
  return {
    id: p.id,
    n: p.name,
    b: p.isBot ? 1 : 0,
    i: p.index,
    x: r2(p.x),
    z: r2(p.z),
    ax: r2(p.ax),
    az: r2(p.az),
    hp: Math.round(p.hp * 10) / 10,
    mh: p.maxHp,
    bu: p.bulbs,
    al: p.alive ? 1 : 0,
    ra: p.respawnAt,
    c: p.cards,
    au: p.activeUntil,
    ar: p.activeReadyAt,
    at: p.attackReadyAt,
    sp: p.spinReadyAt,
    sh: p.shotReadyAt,
    sb: p.speedBoostUntil,
    iv: p.invulnUntil,
    inf: p.infectedUntil,
    q: p.quiz ? 1 : 0,
    st: [p.stats.kills, p.stats.deaths, p.stats.correct, p.stats.wrong, p.stats.answered],
  };
}

/** 瀏覽器：建立一個空的本地狀態，之後用快照填 */
export function createClientState(questions) {
  return createState({ seed: 1, participants: [], questions, endless: true });
}

/**
 * 瀏覽器：把一份快照套到本地狀態上。
 * 角色物件盡量沿用（畫面層用 id 對應模型），只覆寫欄位。
 */
export function applySnapshot(state, msg, selfId) {
  state.tick = msg.k;
  state.bountyId = msg.bo ?? null;
  state.events = msg.e ?? [];

  const byId = new Map(state.players.map((p) => [p.id, p]));
  state.players = msg.p.map((s) => {
    let p = byId.get(s.id);
    if (!p) p = makePlayer(state, { id: s.id, name: s.n, isBot: !!s.b }, s.i);
    p.name = s.n;
    p.isBot = !!s.b;
    if (p.index !== s.i) {
      const fresh = makePlayer(state, { id: s.id, name: s.n, isBot: !!s.b }, s.i);
      p.index = fresh.index;
      p.color = fresh.color;
    }
    p.x = s.x;
    p.z = s.z;
    p.ax = s.ax;
    p.az = s.az;
    p.hp = s.hp;
    p.maxHp = s.mh;
    p.bulbs = s.bu;
    p.alive = !!s.al;
    p.respawnAt = s.ra;
    const cardsKey = JSON.stringify(s.c);
    if (cardsKey !== p._cardsKey) {
      p._cardsKey = cardsKey;
      p.cards = s.c;
      p.loadout = computeLoadout(s.c);
    }
    p.activeUntil = s.au;
    p.activeReadyAt = s.ar;
    p.attackReadyAt = s.at;
    p.spinReadyAt = s.sp;
    p.shotReadyAt = s.sh;
    p.speedBoostUntil = s.sb;
    p.invulnUntil = s.iv;
    p.infectedUntil = s.inf;
    p.quiz = s.q ? { phase: 'answering' } : null;
    [p.stats.kills, p.stats.deaths, p.stats.correct, p.stats.wrong, p.stats.answered] = s.st;
    return p;
  });

  state.aphids = msg.a.map(([x, z, vx, vz, vir]) => ({ x, z, vx, vz, viruliferousUntil: msg.k + vir }));
  state.projectiles = msg.j.map(([id, x, z, vx, vz, ownerId]) => ({ id, x, z, vx, vz, ownerId }));
  msg.o.forEach((occ, i) => {
    if (state.stations[i]) state.stations[i].occupiedBy = occ;
  });
  if (msg.bu) {
    state.bulbs = msg.bu.map(([id, x, z, wait]) => ({ id, x, z, pickupAt: msg.k + wait }));
  }

  // 只給自己的部分
  if (msg.me) {
    const self = state.players.find((p) => p.id === selfId);
    if (self) {
      const q = msg.me.q;
      self.quiz = q
        ? {
            ...q,
            endsAt: q.endsAt ?? Infinity,
            choices: q.choices ? q.choices.map((id) => CARDS_BY_ID.get(id)).filter(Boolean) : null,
          }
        : null;
    }
    msg.me.cd.forEach((left, i) => {
      const st = state.stations[i];
      if (!st) return;
      st.cooldown.clear();
      if (left > 0) st.cooldown.set(selfId, msg.k + left);
    });
  }
  return state;
}

/* ───────────── 名字與聊天的清理（伺服器與瀏覽器都用） ───────────── */

export const NAME_MAX = 10;
export const CHAT_MAX = 60;

/** 去掉控制字元與前後空白，限制長度 */
export function cleanText(text, max) {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, '')
    .trim()
    .slice(0, max);
}

export function cleanName(name) {
  return cleanText(name, NAME_MAX);
}

/** 指令的一次性按鍵：在伺服器兩個 tick 之間收到多份指令時要合併，不能被後面的覆蓋掉 */
export function mergeCommand(prev, next) {
  return {
    mx: num(next.mx),
    mz: num(next.mz),
    ax: num(next.ax, 0),
    az: num(next.az, 1),
    attack: !!(prev?.attack || next.attack),
    spin: !!(prev?.spin || next.spin),
    shoot: !!(prev?.shoot || next.shoot),
    interact: !!(prev?.interact || next.interact),
    use: typeof next.use === 'string' ? next.use.slice(0, 32) : (prev?.use ?? null),
    answer: Number.isInteger(next.answer) ? next.answer : (prev?.answer ?? null),
    pick: Number.isInteger(next.pick) ? next.pick : (prev?.pick ?? null),
  };
}

function num(v, fallback = 0) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(-1, Math.min(1, n));
}
