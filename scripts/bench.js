/**
 * 平衡與效能驗證（企劃書第 8 節）。
 *
 * 驗證兩件事：
 *  1. 只打不答題的玩家，排名應明顯低於會答題的玩家。
 *     做法：一半電腦正常答題（對照組會答），一半完全不去問答台。
 *  2. 不渲染畫面的批次模擬效能。
 *
 * 執行：npm run bench
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Match } from '../src/sim/match.js';
import { leaderboard } from '../src/sim/simulation.js';

const questions = JSON.parse(
  readFileSync(fileURLToPath(new URL('../data/questions.json', import.meta.url)), 'utf8'),
).questions;

const MATCHES = Number(process.argv[2] ?? 30);

function runOne(seed) {
  const m = new Match({ seed, questions });
  // 後四名電腦完全不答題，當作對照組
  m.state.players.forEach((p, i) => {
    p.noQuiz = i >= 4;
  });
  m.runToEnd();

  const board = leaderboard(m.state);
  const rankOf = new Map(board.map((row, i) => [row.id, i + 1]));

  const quizzers = [];
  const brawlers = [];
  for (const p of m.state.players) {
    const row = {
      rank: rankOf.get(p.id),
      bulbs: p.bulbs,
      correct: p.stats.correct,
      answered: p.stats.answered,
      kills: p.stats.kills,
      cards: Object.values(p.cards).reduce((a, b) => a + b, 0),
    };
    (p.noQuiz ? brawlers : quizzers).push(row);
  }
  return { quizzers, brawlers };
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

console.log(`跑 ${MATCHES} 局全電腦對戰（每局 8 分鐘，8 名角色）…\n`);

const t0 = performance.now();
const allQuiz = [];
const allBrawl = [];

for (let seed = 1; seed <= MATCHES; seed++) {
  const { quizzers, brawlers } = runOne(seed);
  allQuiz.push(...quizzers);
  allBrawl.push(...brawlers);
}

const elapsed = (performance.now() - t0) / 1000;

const qRank = mean(allQuiz.map((r) => r.rank));
const bRank = mean(allBrawl.map((r) => r.rank));
const qBulbs = mean(allQuiz.map((r) => r.bulbs));
const bBulbs = mean(allBrawl.map((r) => r.bulbs));
const qCards = mean(allQuiz.map((r) => r.cards));
const bCards = mean(allBrawl.map((r) => r.cards));
const qAnswered = mean(allQuiz.map((r) => r.answered));

console.log('組別        平均名次   平均球根   平均卡數   平均答題數');
console.log('─'.repeat(56));
console.log(
  `會答題      ${qRank.toFixed(2).padStart(6)}   ${qBulbs.toFixed(1).padStart(8)}   ${qCards
    .toFixed(2)
    .padStart(8)}   ${qAnswered.toFixed(2).padStart(10)}`,
);
console.log(
  `只打架      ${bRank.toFixed(2).padStart(6)}   ${bBulbs.toFixed(1).padStart(8)}   ${bCards
    .toFixed(2)
    .padStart(8)}   ${(0).toFixed(2).padStart(10)}`,
);
console.log('─'.repeat(56));

const gap = bRank - qRank;
console.log(`\n名次差距：${gap.toFixed(2)}（正值代表會答題的組別排名較前）`);
console.log(
  gap > 0.5
    ? '✔ 通過：會答題的玩家明顯領先。'
    : '✘ 未通過：答題的誘因不足，需要調整卡片強度或球根獲取速度。',
);

console.log(`\n每局平均答題數（會答題組）：${qAnswered.toFixed(2)} 題`);
console.log(
  qAnswered >= 8
    ? '✔ 通過：達到企劃書第 8 節的每局 8 題目標。'
    : '✘ 未通過：答題頻率偏低，可考慮縮短問答台冷卻。',
);

console.log(`\n效能：${MATCHES} 局耗時 ${elapsed.toFixed(2)} 秒，`
  + `平均每局 ${((elapsed / MATCHES) * 1000).toFixed(0)} ms。`);
