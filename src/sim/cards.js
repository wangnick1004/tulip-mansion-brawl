/**
 * 技能與武器卡。
 *
 * 設計鐵則：**球根只影響體型，技能與武器只能靠答題取得。**
 * 這是為了避免「打架太好玩，沒人答題」（企劃書第 9 節的風險）。
 *
 * 每張卡都扣住一個知識點，玩家記住招式就等於記住概念。
 * ref 欄位對應 TBV_文獻回顧與研究框架.md 第 5 節的文獻編號。
 */

import { TICK_RATE } from './constants.js';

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
    /** 每層增加的攻擊範圍 */
    rangeBonus: 0.35,
    /** 每層增加的傷害 */
    damageBonus: 3,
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
    onHitSpeedTicks: Math.round(1.2 * TICK_RATE),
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
    /** 對低血量目標的額外傷害倍率 */
    executeHpRatio: 0.35,
    executeDamageMult: 2.4,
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
];

export const CARDS_BY_ID = new Map(CARDS.map((c) => [c.id, c]));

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
    actives: [],
  };

  for (const [id, n] of Object.entries(stacks)) {
    if (!n) continue;
    const card = CARDS_BY_ID.get(id);
    if (!card) continue;

    if (card.damageBonus) out.damageBonus += card.damageBonus * n;
    if (card.rangeBonus) out.rangeBonus += card.rangeBonus * n;
    if (card.transmitsInfection) out.transmitsInfection = true;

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
