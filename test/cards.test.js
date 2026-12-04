import test from 'node:test';
import assert from 'node:assert/strict';
import { CARDS, CARDS_BY_ID, drawCardChoices, computeLoadout, describeCard } from '../src/sim/cards.js';
import { LOW_HP_RATIO } from '../src/sim/constants.js';
import { keepBestCard } from '../src/sim/simulation.js';
import { Rng } from '../src/sim/rng.js';

test('每張卡都有知識點、出處與證據等級', () => {
  for (const c of CARDS) {
    assert.ok(c.knowledge && c.knowledge.length > 5, `${c.id} 缺少知識點`);
    assert.ok(c.ref, `${c.id} 缺少出處`);
    assert.ok(['A', 'B', 'C'].includes(c.evidence), `${c.id} 的證據等級不合法`);
  }
});

test('假說等級的卡必須在說明中標示', () => {
  for (const c of CARDS) {
    if (c.evidence === 'C') {
      assert.ok(c.knowledge.includes('假說'), `${c.id} 是 C 級卻沒標示假說`);
    }
  }
});

test('噴藥煙霧刻意設計成弱效且不防感染', () => {
  const spray = CARDS_BY_ID.get('spray_smoke');
  const net = CARDS_BY_ID.get('aphid_net');
  assert.equal(spray.blocksInfection, false, '噴藥不應該防感染');
  assert.equal(net.blocksInfection, true, '防蚜網應該防感染');
  // 減速效果很輕微
  assert.ok(spray.slowMult > 0.8, '噴藥的減速不該太強');
});

test('computeLoadout 累加被動加成', () => {
  const loadout = computeLoadout({ dag_bridge: 2 });
  const card = CARDS_BY_ID.get('dag_bridge');
  assert.equal(loadout.rangeBonus, card.rangeBonus * 2);
  // DAG 橋接只加範圍：一張卡一個效果，玩家才看得懂
  assert.equal(loadout.damageBonus, 0);
});

test('每張卡都有白話的效果說明與使用方式', () => {
  for (const c of CARDS) {
    const d = describeCard(c);
    assert.ok(d.effect && d.effect.length >= 6, `${c.id} 缺少效果說明`);
    assert.ok(d.short && d.short.length <= 12, `${c.id} 的短說明太長：${d.short}`);
    assert.match(d.howTo, c.kind === 'active' ? /主動/ : /被動/);
    assert.ok(!/undefined|NaN/.test(d.effect + d.short), `${c.id} 的說明有未定義的數值：${d.effect}`);
  }
});

test('效果說明的數字來自卡片資料', () => {
  const net = CARDS_BY_ID.get('aphid_net');
  assert.ok(describeCard(net).effect.includes(String(net.durationTicks / 20)));
  assert.ok(describeCard(net).effect.includes(`${Math.round(net.damageReduction * 100)}%`));
});

test('拔除的門檻與血條變紅是同一個數字', () => {
  const roguing = CARDS_BY_ID.get('roguing');
  assert.equal(roguing.executeHpRatio, LOW_HP_RATIO);
  assert.match(describeCard(roguing).effect, /血條變紅/);
});

test('噴藥煙霧的說明直接告訴玩家它刻意很弱', () => {
  assert.match(describeCard('spray_smoke').effect, /刻意.*弱/);
});

test('computeLoadout 的速度加成多層只取最高，不相乘', () => {
  const one = computeLoadout({ flash_transmit: 1 });
  const three = computeLoadout({ flash_transmit: 3 });
  assert.equal(one.onHitSpeedMult, three.onHitSpeedMult, '倍率不該隨層數相乘');
  assert.ok(three.onHitSpeedTicks > one.onHitSpeedTicks, '持續時間應該隨層數增加');
});

test('主動技能多層會縮短冷卻', () => {
  const one = computeLoadout({ aphid_net: 1 }).actives[0];
  const two = computeLoadout({ aphid_net: 2 }).actives[0];
  assert.ok(two.cooldownTicks < one.cooldownTicks);
});

test('drawCardChoices 不會抽出已滿層的卡', () => {
  const rng = new Rng(1);
  const owned = {};
  for (const c of CARDS) owned[c.id] = c.maxStacks;
  const choices = drawCardChoices(rng, 'basic', 3, owned);
  assert.equal(choices.length, 0);
});

test('進階問答台優先給稀有卡', () => {
  const rng = new Rng(2);
  let rareFirst = 0;
  for (let i = 0; i < 50; i++) {
    const choices = drawCardChoices(rng, 'advanced', 3, {});
    if (choices[0] && CARDS_BY_ID.get(choices[0].id).rarity === 'rare') rareFirst++;
  }
  assert.ok(rareFirst > 40, `稀有卡出現率偏低：${rareFirst}/50`);
});

test('drawCardChoices 不會重複同一張卡', () => {
  const rng = new Rng(3);
  for (let i = 0; i < 50; i++) {
    const choices = drawCardChoices(rng, 'basic', 3, {});
    const ids = choices.map((c) => c.id);
    assert.equal(new Set(ids).size, ids.length, '抽到重複的卡');
  }
});

test('死亡後只保留一張最好的卡，層數歸 1', () => {
  const kept = keepBestCard({ dag_bridge: 3, roguing: 1, spray_smoke: 2 });
  // roguing 是稀有卡，應該優先保留
  assert.deepEqual(kept, { roguing: 1 });
});

test('沒有卡時死亡不會出錯', () => {
  assert.deepEqual(keepBestCard({}), {});
});
