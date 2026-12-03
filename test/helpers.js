import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const bankUrl = new URL('../data/questions.json', import.meta.url);

export function loadQuestions() {
  return JSON.parse(readFileSync(fileURLToPath(bankUrl), 'utf8')).questions;
}

/**
 * 把狀態摘要成一串字，用來比對兩次模擬是否完全相同。
 * 可重現性測試就靠這個。
 */
export function stateDigest(state) {
  const rows = state.players.map((p) =>
    [
      p.id,
      p.x.toFixed(6),
      p.z.toFixed(6),
      p.hp,
      p.bulbs,
      p.alive ? 1 : 0,
      JSON.stringify(p.cards),
      p.stats.correct,
      p.stats.wrong,
      p.stats.kills,
    ].join(','),
  );
  rows.push(`bulbs:${state.bulbs.length}`, `tick:${state.tick}`);
  return createHash('sha256').update(rows.join('|')).digest('hex');
}
