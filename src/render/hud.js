/**
 * HUD 與各種視窗，全部用 DOM。
 *
 * 和 scene.js 一樣，這一層只讀模擬狀態；玩家的操作透過 callback 回報給 main.js，
 * 再轉成指令送進模擬核心。
 */

import {
  leaderboard,
  mistakesFor,
  secondsLeft,
  isInfected,
  currentRadius,
} from '../sim/simulation.js';
import { CARDS_BY_ID, describeCard } from '../sim/cards.js';
import { TICK_RATE, QUIZ } from '../sim/constants.js';
import { hasTargetInArc } from './effects.js';

const $ = (id) => document.getElementById(id);

const EVIDENCE_LABEL = {
  A: 'TBV 專屬證據',
  B: '由 potyvirus 屬類推',
  C: '假說／模型',
};

export class Hud {
  /**
   * @param {object} handlers
   * @param {(displayIndex: number) => void} handlers.onAnswer
   * @param {(index: number) => void} handlers.onPick
   * @param {() => void} handlers.onRestart
   */
  constructor(handlers) {
    this.h = handlers;
    this.shownQuestionId = null;
    this.shownPickCount = -1;
    this.explainTimer = null;
    this.toastTimer = null;

    /** 上一次畫出來的內容摘要；沒變就不重建 DOM */
    this.cardsKey = '';
    this.boardKey = '';

    $('again').addEventListener('click', () => this.h.onRestart());

    /*
     * 技能晶片用「事件委派」：監聽外層容器，而不是每個晶片各綁一次。
     *
     * 先前每一幀都把晶片整個重建，手指按下去的那個元素下一幀就被換掉，
     * 所以 .pressed 的按壓效果永遠看不到——這正是「按鈕沒有手感」的一部分。
     * 現在晶片只在內容改變時重建，監聽器綁在不會消失的容器上。
     */
    const cards = $('cards');
    cards.addEventListener('pointerdown', (ev) => {
      const chip = ev.target.closest('.cardchip[data-id]');
      if (!chip) return;
      ev.preventDefault();
      chip.classList.add('pressed');
      navigator.vibrate?.(10);
      this.h.onUseCard?.(chip.dataset.id);
    });
    const release = (ev) => ev.target.closest?.('.cardchip')?.classList.remove('pressed');
    for (const type of ['pointerup', 'pointercancel', 'pointerleave', 'pointerout']) {
      cards.addEventListener(type, release);
    }

    // 解說視窗點一下就關，不必等它自己消失
    $('explain').addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      this.hideExplain();
    });

    // 鍵盤也能答題與選卡（1–4）
    addEventListener('keydown', (e) => {
      const n = Number(e.key);
      if (!Number.isInteger(n) || n < 1 || n > 4) return;
      if (!$('quiz').classList.contains('hidden')) this.h.onAnswer(n - 1);
      else if (!$('pick').classList.contains('hidden')) this.h.onPick(n - 1);
    });
  }

  update(state, selfId) {
    const self = state.players.find((p) => p.id === selfId);
    if (!self) return;

    // 計時
    const s = secondsLeft(state);
    $('timer').textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

    // 自己的球根
    $('bulbs').textContent = self.bulbs;

    // 狀態提示
    const notes = [];
    if (isInfected(state, self)) notes.push('已感染：攻擊力下降');
    $('status').textContent = notes.join(' · ');

    // 被擊倒時畫面正中央要看得到，角落的小字在混戰中不會有人注意
    const down = !self.alive && state.status === 'running';
    const banner = $('down-banner');
    banner.classList.toggle('hidden', !down);
    if (down) {
      const left = Math.max(1, Math.ceil((self.respawnAt - state.tick) / TICK_RATE));
      $('down-count').textContent = left;
    }

    this.updateLeaderboard(state, selfId);
    this.updateCards(state, self);
    this.updateQuiz(state, self);
    this.updateTouchButtons(state, self);

    if (state.status === 'ended') this.showResult(state, selfId);
  }

  /**
   * 排行榜。
   *
   * 手機螢幕放不下八行——直式時它會吃掉畫面上方三成——所以小螢幕只列前四名，
   * 自己若不在前四，就補一行在最後，玩家還是知道自己第幾。
   */
  updateLeaderboard(state, selfId) {
    const full = leaderboard(state);
    const compact = innerWidth < 900 || innerHeight < 500;

    let rows;
    if (!compact) {
      rows = full.map((row, i) => ({ row, rank: i + 1 }));
    } else {
      rows = full.slice(0, 4).map((row, i) => ({ row, rank: i + 1 }));
      const selfIndex = full.findIndex((r) => r.id === selfId);
      if (selfIndex >= 4) {
        rows.push({ row: full[selfIndex], rank: selfIndex + 1 });
      }
    }

    // 每幀都重建八行 DOM 在手機上是白白的負擔；內容沒變就跳過
    const key = rows.map(({ row, rank }) => `${rank}${row.id}:${row.bulbs}:${row.correct}`).join('|');
    if (key === this.boardKey) return;
    this.boardKey = key;

    const el = $('leaderboard');
    el.innerHTML = '';
    for (const { row, rank } of rows) {
      const li = document.createElement('li');
      if (row.id === selfId) li.className = 'self';
      const name = document.createElement('span');
      name.textContent = `${rank}. ${row.name}`;
      if (row.isBot) name.classList.add('bot');
      const score = document.createElement('span');
      score.textContent = `${row.bulbs} · ✓${row.correct}`;
      li.append(name, score);
      el.appendChild(li);
    }
  }

  updateCards(state, self) {
    const el = $('cards');
    const actives = self.loadout.actives;

    // 只有「擁有哪些卡、各幾層」改變時才重建；冷卻秒數就地更新
    const passives = Object.entries(self.cards).filter(([id]) => {
      const c = CARDS_BY_ID.get(id);
      return c && c.kind === 'passive';
    });
    const key =
      actives.map((a) => `${a.id}x${a.stacks}`).join(',') +
      '/' +
      passives.map(([id, n]) => `${id}x${n}`).join(',');

    if (key !== this.cardsKey) {
      this.cardsKey = key;
      el.innerHTML = '';

      actives.forEach((a, i) => {
        const card = CARDS_BY_ID.get(a.id);
        const div = document.createElement('div');
        div.className = 'cardchip active';
        div.dataset.id = a.id;
        div.innerHTML =
          `<span class="key">${i + 1}</span>${card.name}` +
          (a.stacks > 1 ? ` ×${a.stacks}` : '') +
          `<small class="what">${describeCard(card).short}</small>` +
          `<small class="cd"></small>`;
        el.appendChild(div);
      });

      // 被動卡也顯示出來，讓玩家知道自己拿了什麼
      for (const [id, n] of passives) {
        const card = CARDS_BY_ID.get(id);
        const div = document.createElement('div');
        div.className = 'cardchip passive';
        div.innerHTML =
          `${card.name}${n > 1 ? ` ×${n}` : ''}` +
          `<small class="what">${describeCard(card).short}</small>`;
        el.appendChild(div);
      }
    }

    for (const chip of el.querySelectorAll('.cardchip[data-id]')) {
      const readyAt = self.activeReadyAt[chip.dataset.id] ?? 0;
      const cooling = state.tick < readyAt;
      chip.classList.toggle('cooling', cooling);
      const cd = chip.querySelector('.cd');
      const text = cooling ? `${Math.ceil((readyAt - state.tick) / TICK_RATE)}s` : '';
      if (cd.textContent !== text) cd.textContent = text;
    }
  }

  /**
   * 讓動作鍵在真的可用時亮起來。
   *
   * 試玩回饋是「不知道怎麼攻擊，也不知道往哪裡攻擊」。腳下的扇形解決了方向，
   * 這裡解決時機：打得到人時攻擊鍵會亮，站得到問答台時答題鍵會亮。
   */
  updateTouchButtons(state, self) {
    const attack = $('btn-attack');
    const interact = $('btn-interact');
    if (!attack || !interact) return;

    const playable = self.alive && !self.quiz && state.status === 'running';

    const canHit = playable && hasTargetInArc(state, self);
    attack.classList.toggle('ready', canHit);

    const canQuiz = playable && interactBlockReason(state, self) === null;
    interact.classList.toggle('ready', canQuiz);
  }

  /**
   * 短暫的提示文字。
   *
   * 試玩時最常見的困惑是「按了答題沒反應」：其實是電腦剛好先站上去，
   * 或這台還在冷卻。模擬核心會安靜地忽略這個指令，畫面就必須說明原因。
   */
  toast(text) {
    const el = $('toast');
    el.textContent = text;
    el.classList.remove('hidden');
    // 重新觸發淡入動畫
    el.classList.remove('show');
    void el.offsetWidth;
    el.classList.add('show');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => el.classList.add('hidden'), 1800);
  }

  updateQuiz(state, self) {
    const quiz = self.quiz;

    if (!quiz) {
      $('quiz').classList.add('hidden');
      $('pick').classList.add('hidden');
      this.shownQuestionId = null;
      this.shownPickCount = -1;
      return;
    }

    if (quiz.phase === 'answering') {
      $('pick').classList.add('hidden');
      $('quiz').classList.remove('hidden');

      const q = state.questions.get(quiz.questionId);
      const left = Math.ceil((quiz.endsAt - state.tick) / TICK_RATE);
      $('quiz-timer').textContent = `${Math.max(0, left)}s`;

      // 只在換題時重建 DOM，避免每幀重畫
      if (this.shownQuestionId !== quiz.questionId) {
        this.shownQuestionId = quiz.questionId;

        $('quiz-tier').innerHTML =
          `<span class="tag">${quiz.tier === 'advanced' ? '進階題' : '基礎題'}</span>`;
        const isHypothesis = q.evidence === 'C';
        $('quiz-evidence').innerHTML =
          `<span class="tag${isHypothesis ? ' hypothesis' : ''}">${EVIDENCE_LABEL[q.evidence]}</span>`;
        $('quiz-stem').textContent = q.stem;

        const box = $('quiz-options');
        box.innerHTML = '';
        quiz.order.forEach((originalIndex, displayIndex) => {
          const btn = document.createElement('button');
          btn.className = 'opt';
          btn.innerHTML = `<span class="num">${displayIndex + 1}</span>`;
          btn.appendChild(document.createTextNode(q.options[originalIndex]));
          btn.addEventListener('click', () => this.h.onAnswer(displayIndex));
          box.appendChild(btn);
        });
      }
      return;
    }

    if (quiz.phase === 'picking') {
      $('quiz').classList.add('hidden');
      $('pick').classList.remove('hidden');

      if (this.shownPickCount !== quiz.choices.length || this.shownQuestionId !== null) {
        this.shownQuestionId = null;
        this.shownPickCount = quiz.choices.length;

        const box = $('pick-options');
        box.innerHTML = '';
        quiz.choices.forEach((card, i) => {
          const btn = document.createElement('button');
          btn.className = 'cardopt';
          const d = describeCard(card);
          const rare = card.rarity === 'rare' ? '<span class="rare">稀有</span>' : '';
          const kind = `<span class="kind ${card.kind}">${card.kind === 'active' ? '主動' : '被動'}</span>`;
          const owned = self.cards[card.id] ?? 0;
          const stack = owned > 0 ? `<span class="owned">已有 ${owned} 層</span>` : '';
          // 先講「這張卡做什麼」，再講背後的知識：實機回饋是看不懂技能有什麼用
          btn.innerHTML =
            `<div class="name"><span class="num">${i + 1}</span>${card.name}${kind}${rare}${stack}</div>` +
            `<div class="effect">${d.effect}</div>` +
            `<div class="howto">${d.howTo}</div>` +
            `<div class="know"><span class="lbl">為什麼</span>${card.knowledge}</div>` +
            `<div class="know ref">出處 ${card.ref}（證據等級 ${card.evidence}）</div>`;
          btn.addEventListener('click', () => this.h.onPick(i));
          box.appendChild(btn);
        });
      }
    }
  }

  /** 答錯時跳出解說，停留幾秒 */
  showExplain(state, questionId, chosenOriginal, timedOut) {
    const q = state.questions.get(questionId);
    if (!q) return;

    $('explain-title').textContent = timedOut ? '時間到' : '答錯了';
    $('explain-answer').innerHTML =
      `正確答案：<strong>${q.options[q.answer]}</strong>` +
      (timedOut || chosenOriginal < 0 ? '' : `<br>你選的是：${q.options[chosenOriginal]}`);
    $('explain-body').textContent = q.explain;
    $('explain-ref').textContent = `出處 ${q.ref} · 證據等級 ${q.evidence}（${EVIDENCE_LABEL[q.evidence]}）`;

    $('explain').classList.remove('hidden');
    clearTimeout(this.explainTimer);

    // 停留時間跟著字數走：短的解說不必卡六秒，長的也要讓人讀得完。
    // 點一下就能提早關掉，所以寧可給長一點。
    const chars = q.explain.length + q.options[q.answer].length;
    const ms = Math.min(14000, Math.max(5000, 2500 + chars * 70));
    this.explainTimer = setTimeout(() => this.hideExplain(), ms);
  }

  hideExplain() {
    clearTimeout(this.explainTimer);
    $('explain').classList.add('hidden');
  }

  showResult(state, selfId) {
    const panel = $('result');
    if (!panel.classList.contains('hidden')) return;
    panel.classList.remove('hidden');

    const board = leaderboard(state);
    const el = $('final-board');
    el.innerHTML = '';
    for (const row of board) {
      const li = document.createElement('li');
      if (row.id === selfId) li.className = 'self';
      li.textContent =
        `${row.name}　${row.bulbs} 球根　答對 ${row.correct}／${row.answered}　擊倒 ${row.kills}`;
      el.appendChild(li);
    }

    // 整局答錯的題目與解說——這是學習的重點
    const box = $('final-mistakes');
    box.innerHTML = '';
    const mistakes = mistakesFor(state, selfId);
    if (mistakes.length === 0) {
      box.innerHTML = '<p class="e">這一局沒有答錯，不錯。</p>';
      return;
    }
    for (const m of mistakes) {
      const q = m.question;
      const div = document.createElement('div');
      div.className = 'item';
      div.innerHTML =
        `<div class="q">${q.stem}</div>` +
        `<div class="a">正確答案：${q.options[q.answer]}` +
        (m.timedOut ? '（你沒有在時間內作答）' : '') +
        `</div>` +
        `<div class="e">${q.explain}</div>` +
        `<div class="e ref">出處 ${q.ref} · 證據等級 ${q.evidence}</div>`;
      box.appendChild(div);
    }
  }

  reset() {
    $('result').classList.add('hidden');
    this.hideExplain();
    $('down-banner').classList.add('hidden');
    $('toast').classList.add('hidden');
    this.cardsKey = '';
    this.boardKey = '';
    $('quiz').classList.add('hidden');
    $('pick').classList.add('hidden');
    this.shownQuestionId = null;
    this.shownPickCount = -1;
  }
}

/**
 * 現在按「答題」會不會成功；不會的話回傳給玩家看的原因，會的話回傳 null。
 *
 * 條件與 simulation.js 的 stepStationInteract 一致：在互動範圍內、沒人佔用、不在冷卻中。
 * 範圍內有多台時，只要有一台可用就算可以。
 */
export function interactBlockReason(state, self) {
  if (!self.alive) return '被擊倒時不能答題';
  if (self.quiz) return null;

  const q = self.queue;
  if (q && q.basicAt >= q.basic.length && q.advancedAt >= q.advanced.length) {
    return '這一局的題目你都答過了';
  }

  const reach = QUIZ.interactRadius + currentRadius(self);
  let nearest = null;
  for (const s of state.stations) {
    const d = Math.hypot(s.x - self.x, s.z - self.z);
    if (d > reach) continue;
    if (!s.occupiedBy && state.tick >= (s.cooldown.get(self.id) ?? 0)) return null;
    if (!nearest || d < nearest.d) nearest = { s, d };
  }

  if (!nearest) return '先走到發亮的問答台旁邊';
  const { s } = nearest;
  if (s.occupiedBy) {
    const who = state.players.find((p) => p.id === s.occupiedBy);
    return `${who?.name ?? '有人'} 正在這台答題`;
  }
  const left = Math.ceil(((s.cooldown.get(self.id) ?? 0) - state.tick) / TICK_RATE);
  return `這台還要等 ${left} 秒才能再答`;
}

export { QUIZ };
