import test from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../src/sim/match.js';
import { leaderboard } from '../src/sim/simulation.js';
import { loadQuestions } from './helpers.js';

const questions = loadQuestions();

/**
 * 企劃書第 8 節的驗收項目：
 * 「只打不答題的玩家，排名應明顯低於會答題的玩家」。
 *
 * 做法：一半電腦正常答題，一半完全不去問答台（p.noQuiz），
 * 跑若干局後比較平均名次。完整版見 scripts/bench.js。
 */
function runMatch(seed) {
  const m = new Match({ seed, questions });
  m.state.players.forEach((p, i) => {
    p.noQuiz = i >= 4;
  });
  m.runToEnd();

  const rankOf = new Map(leaderboard(m.state).map((row, i) => [row.id, i + 1]));
  const quiz = [];
  const brawl = [];
  for (const p of m.state.players) {
    (p.noQuiz ? brawl : quiz).push({
      rank: rankOf.get(p.id),
      answered: p.stats.answered,
    });
  }
  return { quiz, brawl };
}

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

test('會答題的玩家平均名次明顯優於只打架的玩家', () => {
  const quizRanks = [];
  const brawlRanks = [];

  for (let seed = 1; seed <= 12; seed++) {
    const { quiz, brawl } = runMatch(seed);
    quizRanks.push(...quiz.map((r) => r.rank));
    brawlRanks.push(...brawl.map((r) => r.rank));
  }

  const q = mean(quizRanks);
  const b = mean(brawlRanks);
  assert.ok(
    b - q > 0.5,
    `答題的誘因不足：會答題平均名次 ${q.toFixed(2)}，只打架 ${b.toFixed(2)}`,
  );
});

test('每局平均答題數達到 8 題的目標', () => {
  const counts = [];
  for (let seed = 1; seed <= 8; seed++) {
    const { quiz } = runMatch(seed);
    counts.push(...quiz.map((r) => r.answered));
  }
  const avg = mean(counts);
  assert.ok(avg >= 8, `每局平均只答了 ${avg.toFixed(2)} 題`);
});

test('不答題的玩家確實一題都沒答', () => {
  const { brawl } = runMatch(1);
  for (const r of brawl) assert.equal(r.answered, 0);
});

test('批次模擬的效能足以做平衡測試', () => {
  const t0 = performance.now();
  const n = 5;
  for (let seed = 100; seed < 100 + n; seed++) {
    new Match({ seed, questions }).runToEnd();
  }
  const perMatch = (performance.now() - t0) / n;
  // 一局 8 分鐘的遊戲內時間，不渲染畫面應該遠低於 1 秒
  assert.ok(perMatch < 1000, `每局耗時 ${perMatch.toFixed(0)} ms，太慢`);
});
