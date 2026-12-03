import test from 'node:test';
import assert from 'node:assert/strict';
import { loadQuestions } from './helpers.js';

const questions = loadQuestions();

/**
 * 企劃書 5.3 節訂的題量與配比。
 * 傳播機制題數最多，因為它是報告的主線，也最能支撐技能設計。
 */
const TARGET = {
  taxonomy: { basic: 6, advanced: 2 },
  transmission: { basic: 8, advanced: 4 },
  control: { basic: 8, advanced: 2 },
  color: { basic: 3, advanced: 2 },
  history: { basic: 3, advanced: 2 },
};

test('題庫共 40 題，基礎 28、進階 12', () => {
  assert.equal(questions.length, 40);
  assert.equal(questions.filter((q) => q.difficulty === 'basic').length, 28);
  assert.equal(questions.filter((q) => q.difficulty === 'advanced').length, 12);
});

test('每個主題的題數與難度配比符合企劃書 5.3 節', () => {
  for (const [topic, want] of Object.entries(TARGET)) {
    const list = questions.filter((q) => q.topic === topic);
    const basic = list.filter((q) => q.difficulty === 'basic').length;
    const advanced = list.filter((q) => q.difficulty === 'advanced').length;
    assert.equal(basic, want.basic, `${topic} 的基礎題數不對：${basic}，應為 ${want.basic}`);
    assert.equal(
      advanced,
      want.advanced,
      `${topic} 的進階題數不對：${advanced}，應為 ${want.advanced}`,
    );
  }
});

test('沒有配比表以外的主題', () => {
  for (const q of questions) {
    assert.ok(TARGET[q.topic], `${q.id} 的主題 ${q.topic} 不在配比表中`);
  }
});

test('花色主題不得出現 B 級證據', () => {
  // 花青素本身與症狀外觀有 TBV／鬱金香的直接文獻支持（A），
  // 但 TBV 作用在哪個分子節點仍無實驗證據，只能是模型（C）。
  // 這裡不該出現「從其他 potyvirus 類推」的 B 級主張。
  for (const q of questions.filter((x) => x.topic === 'color')) {
    assert.ok(['A', 'C'].includes(q.evidence), `${q.id} 的證據等級不該是 ${q.evidence}`);
  }
});

test('每題的欄位都齊全', () => {
  for (const q of questions) {
    assert.ok(q.id, '缺少 id');
    assert.ok(q.stem, `${q.id} 缺少題幹`);
    assert.ok(Array.isArray(q.options), `${q.id} 缺少選項`);
    assert.equal(q.options.length, 4, `${q.id} 不是四選一`);
    assert.ok(Number.isInteger(q.answer), `${q.id} 缺少正確答案`);
    assert.ok(q.answer >= 0 && q.answer < 4, `${q.id} 的答案索引越界`);
    assert.ok(q.explain && q.explain.length > 10, `${q.id} 缺少解說`);
    assert.ok(q.ref, `${q.id} 缺少出處`);
  }
});

test('id 不重複', () => {
  const ids = questions.map((q) => q.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('難度只有 basic 與 advanced', () => {
  for (const q of questions) {
    assert.ok(['basic', 'advanced'].includes(q.difficulty), `${q.id} 難度不合法`);
  }
});

test('證據等級只有 A、B、C', () => {
  for (const q of questions) {
    assert.ok(['A', 'B', 'C'].includes(q.evidence), `${q.id} 的證據等級不合法：${q.evidence}`);
  }
});

test('C 級（假說）題目必須在題幹或解說中標示', () => {
  for (const q of questions.filter((x) => x.evidence === 'C')) {
    const text = q.stem + q.explain;
    assert.ok(
      text.includes('假說') || text.includes('模型'),
      `${q.id} 是 C 級，卻沒有標示假說或模型`,
    );
  }
});

test('B 級題目的解說要註明是從其他 potyvirus 類推', () => {
  for (const q of questions.filter((x) => x.evidence === 'B')) {
    assert.ok(
      q.explain.includes('potyvirus 屬') || q.explain.includes('類推'),
      `${q.id} 是 B 級，解說沒註明證據來源`,
    );
  }
});

test('五個主題都有題目', () => {
  const topics = new Set(questions.map((q) => q.topic));
  for (const t of ['taxonomy', 'transmission', 'control', 'color', 'history']) {
    assert.ok(topics.has(t), `缺少主題：${t}`);
  }
});

test('每個主題至少有一題基礎題', () => {
  const byTopic = new Map();
  for (const q of questions) {
    if (!byTopic.has(q.topic)) byTopic.set(q.topic, []);
    byTopic.get(q.topic).push(q);
  }
  for (const [topic, list] of byTopic) {
    assert.ok(
      list.some((q) => q.difficulty === 'basic'),
      `${topic} 沒有基礎題`,
    );
  }
});

test('選項沒有重複文字', () => {
  for (const q of questions) {
    assert.equal(new Set(q.options).size, 4, `${q.id} 有重複的選項`);
  }
});

test('進階題數量足夠讓交易廳的問答台運作', () => {
  const advanced = questions.filter((q) => q.difficulty === 'advanced');
  assert.ok(advanced.length >= 5, `進階題太少：${advanced.length}`);
});
