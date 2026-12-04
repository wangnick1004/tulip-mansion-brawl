/**
 * 技能與武器卡。
 *
 * 設計鐵則：**球根只影響體型，技能與武器只能靠答題取得。**
 * 這是為了避免「打架太好玩，沒人答題」（企劃書第 9 節的風險）。
 *
 * 每張卡都扣住一個知識點，玩家記住招式就等於記住概念。
 * ref 欄位對應 TBV_文獻回顧與研究框架.md 第 5 節的文獻編號。
 */

import { TICK_RATE, LOW_HP_RATIO, INFECTION } from './constants.js';

/**
 * 卡片效果以資料描述，由 simulation.js 讀取套用。
 * 可累疊的卡用 stacks 計次；主動技能有冷卻與持續時間。
 */
export const CARDS = [
  {
    id: 'stylet_thrust',
    name: '口針突刺',
    rarity: 'common',
    kind: 'active',
    maxStacks: 3,
    cooldownTicks: 6 * TICK_RATE,
    durationTicks: Math.round(0.25 * TICK_RATE),
    /** 衝刺速度倍率 */
    dashSpeedMult: 4.2,
    knowledge: '蚜蟲只需短暫試探表皮細胞，就能取得與接種病毒。',
    ref: 'P6',
    evidence: 'B',
  },
  {
    id: 'dag_bridge',
    name: 'DAG 橋接',
    rarity: 'common',
    kind: 'passive',
    maxStacks: 3,
    /**
     * 每層增加的攻擊範圍。
     * 先前同時加範圍與傷害，兩個效果混在一起說不清楚；改成只加範圍，
     * 而且腳下的攻擊扇形會直接變長，拿到就看得見效果。
     */
    rangeBonus: 0.5,
    knowledge:
      '外殼蛋白的 DAG motif 與 HC-Pro 結合，是蚜蟲傳播的必要條件；突變會破壞傳播，但不影響病毒本身的感染力。',
    ref: 'P7, P10',
    evidence: 'B',
  },
  {
    id: 'flash_transmit',
    name: '快閃傳播',
    rarity: 'common',
    kind: 'passive',
    maxStacks: 3,
    /** 命中後的加速倍率與持續時間（刻意很短） */
    onHitSpeedMult: 1.5,
    onHitSpeedTicks: 2 * TICK_RATE,
    knowledge: '非持續性傳播：病毒鬆散附著於口針，停留時間極短，所以效果很快就消失。',
    ref: 'P6',
    evidence: 'B',
  },
  {
    id: 'aphid_net',
    name: '防蚜網',
    rarity: 'common',
    kind: 'active',
    maxStacks: 2,
    cooldownTicks: 14 * TICK_RATE,
    durationTicks: 4 * TICK_RATE,
    /** 展開期間的傷害減免 */
    damageReduction: 0.75,
    /** 展開期間免疫蚜蟲感染 */
    blocksInfection: true,
    knowledge: '防蚜網罩能阻止傳播——物理屏障有效，因為它直接擋住媒介。',
    ref: 'R4',
    evidence: 'A',
  },
  {
    id: 'spray_smoke',
    name: '噴藥煙霧',
    rarity: 'common',
    kind: 'active',
    maxStacks: 2,
    cooldownTicks: 10 * TICK_RATE,
    durationTicks: 3 * TICK_RATE,
    radius: 5.0,
    /** 刻意設計成效果很弱：只減速一點點，而且不防感染 */
    slowMult: 0.85,
    blocksInfection: false,
    knowledge:
      '化學噴霧無法控制 TBV：蚜蟲在被殺死前就已完成接種。這張卡刻意做得很弱，就是要讓你親自感受到。',
    ref: 'R4',
    evidence: 'A',
  },
  {
    id: 'roguing',
    name: '拔除',
    rarity: 'rare',
    kind: 'passive',
    maxStacks: 2,
    /** 對「血條變紅」的目標傷害加倍；門檻與血條變色共用 LOW_HP_RATIO */
    executeHpRatio: LOW_HP_RATIO,
    executeDamageMult: 2,
    knowledge: '在網罩下徹底拔除病株，可以清除病毒——但前提是先擋住媒介，否則會不斷重新感染。',
    ref: 'R4',
    evidence: 'A',
  },
  {
    id: 'latent_carrier',
    name: '隱性帶原',
    rarity: 'rare',
    kind: 'active',
    maxStacks: 2,
    cooldownTicks: 18 * TICK_RATE,
    durationTicks: 3 * TICK_RATE,
    /** 隱身：其他角色與電腦都看不到 */
    invisible: true,
    knowledge:
      '白色與黃色品種感染後通常不顯症狀，因此可能成為看不出來的傳染源，這讓田間診斷變得困難。',
    ref: 'R2',
    evidence: 'A',
  },
  {
    id: 'broken_bloom',
    name: '碎色之花',
    rarity: 'rare',
    kind: 'passive',
    maxStacks: 1,
    /** 攻擊附帶斑駁特效與感染傳遞 */
    damageBonus: 6,
    /** 命中時把感染傳給對手 */
    transmitsInfection: true,
    knowledge:
      '【假說】2025 年的數學模型提出：病毒抑制花青素表現，並與病毒增殖交互作用，形成類似 Turing 不穩定性的活化子—受質機制，再加上位置資訊機制，就能產生條紋。這是模型，不是已驗證的分子機制。',
    ref: 'P12',
    evidence: 'C',
  },

  /* ── 第十輪新增：攻擊、防禦、回血與特殊能力 ── */
  {
    id: 'tulip_mania',
    name: '鬱金香狂熱',
    rarity: 'common',
    kind: 'passive',
    maxStacks: 3,
    /** 每層增加的傷害 */
    damageBonus: 5,
    knowledge:
      '17 世紀荷蘭的鬱金香狂熱中，最昂貴的正是花瓣帶火焰條紋的「碎色」鬱金香——當時沒有人知道，那其實是病毒造成的。',
    ref: 'R1, P12',
    evidence: 'A',
  },
  {
    id: 'clean_stock',
    name: '健康種球',
    rarity: 'common',
    kind: 'passive',
    maxStacks: 3,
    /** 每層減少的受到傷害比例（相乘） */
    damageReduction: 0.12,
    knowledge: 'TBV 會留存在受感染的鱗莖裡，所以從沒有病毒的健康種球開始種，是預防的第一步。',
    ref: 'R2',
    evidence: 'A',
  },
  {
    id: 'bulb_reserve',
    name: '鱗莖養分',
    rarity: 'common',
    kind: 'passive',
    maxStacks: 3,
    /** 每層每秒回復的血量 */
    regenPerSec: 2,
    knowledge:
      '鬱金香靠鱗莖儲存養分、每年重新長出來；但受感染的鱗莖也會把 TBV 一起留下來，一代傳一代。',
    ref: 'R2',
    evidence: 'A',
  },
  {
    id: 'rt_qpcr',
    name: 'RT-qPCR 檢測',
    rarity: 'common',
    kind: 'active',
    maxStacks: 2,
    cooldownTicks: 16 * TICK_RATE,
    durationTicks: Math.round(0.5 * TICK_RATE),
    /** 立即回復最大血量的比例 */
    healRatio: 0.35,
    /** 同時清除感染 */
    curesInfection: true,
    knowledge:
      '分子檢測（一步式 RT-qPCR）能一次驗出 TBV 等六種鬱金香與百合病毒，及早找出病株才能及早處理。',
    ref: 'P5',
    evidence: 'A',
  },
  {
    id: 'polyprotein',
    name: '多蛋白複製',
    rarity: 'rare',
    kind: 'passive',
    maxStacks: 2,
    /** 每層：造成傷害的這個比例轉成自己的血 */
    lifesteal: 0.2,
    knowledge:
      'TBV 屬 Potyvirus：基因體先轉譯成一整條多蛋白，再由病毒自己的蛋白酶切開，借用寄主的資源複製自己。',
    ref: 'R1, R2',
    evidence: 'B',
  },
];

export const CARDS_BY_ID = new Map(CARDS.map((c) => [c.id, c]));

/* ───────────────────────── 給玩家看的效果說明 ─────────────────────────
 *
 * 實機回饋：「不曉得技能的能力有什麼用」。選卡畫面原本只有名稱和知識點，
 * 卡片實際做什麼完全沒寫。這裡為每張卡寫一句白話的效果。
 *
 * 說明裡的數字一律從卡片資料讀，不手寫——改了數值，說明會自動跟著改，
 * 不會出現「說明寫 4 秒，實際 3 秒」。
 */

const sec = (ticks) => {
  const s = ticks / TICK_RATE;
  return Number.isInteger(s) ? String(s) : s.toFixed(1);
};
const pct = (x) => `${Math.round(x * 100)}%`;

const EFFECTS = {
  stylet_thrust: (c) => ({
    effect: '往面向的方向衝刺一段，用來追人或逃跑',
    short: '衝刺！',
  }),
  dag_bridge: (c) => ({
    effect: `攻擊範圍變大：腳下的扇形每層長 ${c.rangeBonus}（最多 ${c.maxStacks} 層）`,
    short: '攻擊範圍變大',
  }),
  flash_transmit: (c) => ({
    effect: `打中人之後 ${sec(c.onHitSpeedTicks)} 秒內跑得比較快（×${c.onHitSpeedMult}）`,
    short: '打中後加速',
  }),
  aphid_net: (c) => ({
    effect: `${sec(c.durationTicks)} 秒內受到的傷害減少 ${pct(c.damageReduction)}，蚜蟲也感染不了你`,
    short: `${sec(c.durationTicks)} 秒內幾乎不受傷`,
  }),
  spray_smoke: (c) => ({
    effect: `周圍的對手變慢一點點，持續 ${sec(c.durationTicks)} 秒。刻意做得很弱——噴藥擋不住 TBV`,
    short: '周圍對手稍微變慢',
  }),
  roguing: (c) => ({
    effect: `對血條變紅（剩不到 ${pct(c.executeHpRatio)}）的對手，傷害 ×${c.executeDamageMult}`,
    short: '對殘血對手傷害加倍',
  }),
  latent_carrier: (c) => ({
    effect: `隱身 ${sec(c.durationTicks)} 秒：電腦看不到你，不會追你`,
    short: `隱身 ${sec(c.durationTicks)} 秒`,
  }),
  broken_bloom: (c) => ({
    effect: `攻擊力 +${c.damageBonus}；打中會讓對手感染，對手的攻擊力 -${pct(1 - INFECTION.infectedDamageMult)}`,
    short: '攻擊會傳染',
  }),
  tulip_mania: (c) => ({
    effect: `每次攻擊的傷害 +${c.damageBonus}（最多 ${c.maxStacks} 層）`,
    short: `傷害 +${c.damageBonus}`,
  }),
  clean_stock: (c) => ({
    effect: `受到的傷害減少 ${pct(c.damageReduction)}（每層再減，最多 ${c.maxStacks} 層）`,
    short: `受傷 -${pct(c.damageReduction)}`,
  }),
  bulb_reserve: (c) => ({
    effect: `每秒回復 ${c.regenPerSec} 點血（每層再加，最多 ${c.maxStacks} 層）`,
    short: `每秒回 ${c.regenPerSec} 血`,
  }),
  rt_qpcr: (c) => ({
    effect: `立刻回復 ${pct(c.healRatio)} 的血，並清除身上的感染`,
    short: `回血 ${pct(c.healRatio)}、解感染`,
  }),
  polyprotein: (c) => ({
    effect: `打出去的傷害有 ${pct(c.lifesteal)} 變成自己的血（每層再加）`,
    short: `吸血 ${pct(c.lifesteal)}`,
  }),
};

/**
 * 一張卡的白話說明。
 * @returns {{ effect: string, short: string, howTo: string }}
 */
export function describeCard(card) {
  const c = typeof card === 'string' ? CARDS_BY_ID.get(card) : card;
  const text = EFFECTS[c.id](c);
  return {
    ...text,
    howTo: c.kind === 'active' ? '主動：點右側的技能鈕發動' : '被動：拿到就一直有效',
  };
}

/**
 * 依問答台等級抽出可選的卡。
 * 基礎題給普通卡，進階題（交易廳）給稀有卡。
 *
 * @param {import('./rng.js').Rng} rng
 * @param {'basic'|'advanced'} tier
 * @param {number} count 要抽幾張
 * @param {Record<string, number>} ownedStacks 玩家已持有的層數
 */
export function drawCardChoices(rng, tier, count, ownedStacks = {}) {
  const wantRarity = tier === 'advanced' ? 'rare' : 'common';

  const available = CARDS.filter((c) => {
    const have = ownedStacks[c.id] ?? 0;
    return have < c.maxStacks;
  });

  const preferred = available.filter((c) => c.rarity === wantRarity);
  const fallback = available.filter((c) => c.rarity !== wantRarity);

  // 優先抽對應稀有度的卡，不足時才補另一種
  const pool = rng.shuffle(preferred).concat(rng.shuffle(fallback));
  return pool.slice(0, count);
}

/**
 * 把玩家持有的卡層數彙總成實際生效的數值。
 * 回傳純資料，方便測試與除錯顯示。
 *
 * @param {Record<string, number>} stacks
 */
export function computeLoadout(stacks) {
  const out = {
    damageBonus: 0,
    rangeBonus: 0,
    onHitSpeedMult: 1,
    onHitSpeedTicks: 0,
    executeHpRatio: 0,
    executeDamageMult: 1,
    transmitsInfection: false,
    /** 受到傷害的倍率（健康種球） */
    damageTakenMult: 1,
    /** 每秒回血（鱗莖養分） */
    regenPerSec: 0,
    /** 吸血比例（多蛋白複製） */
    lifesteal: 0,
    actives: [],
  };

  for (const [id, n] of Object.entries(stacks)) {
    if (!n) continue;
    const card = CARDS_BY_ID.get(id);
    if (!card) continue;

    if (card.damageBonus) out.damageBonus += card.damageBonus * n;
    if (card.rangeBonus) out.rangeBonus += card.rangeBonus * n;
    if (card.transmitsInfection) out.transmitsInfection = true;
    // 被動的減傷才算進來；防蚜網的減傷是主動技能，發動時另外算
    if (card.kind === 'passive' && card.damageReduction) out.damageTakenMult *= Math.pow(1 - card.damageReduction, n);
    if (card.regenPerSec) out.regenPerSec += card.regenPerSec * n;
    if (card.lifesteal) out.lifesteal += card.lifesteal * n;

    if (card.onHitSpeedMult) {
      // 多層只取最高，不相乘，避免速度爆掉
      out.onHitSpeedMult = Math.max(out.onHitSpeedMult, card.onHitSpeedMult);
      out.onHitSpeedTicks = Math.max(out.onHitSpeedTicks, card.onHitSpeedTicks * n);
    }
    if (card.executeDamageMult) {
      out.executeHpRatio = Math.max(out.executeHpRatio, card.executeHpRatio);
      out.executeDamageMult = Math.max(out.executeDamageMult, card.executeDamageMult);
    }

    if (card.kind === 'active') {
      out.actives.push({
        id: card.id,
        stacks: n,
        // 多層縮短冷卻：每層減 15%
        cooldownTicks: Math.round(card.cooldownTicks * Math.pow(0.85, n - 1)),
        durationTicks: card.durationTicks,
      });
    }
  }

  return out;
}
