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
import { CARDS_BY_ID } from '../sim/cards.js';
import { TICK_RATE, QUIZ, PLAYER } from '../sim/constants.js';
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

    $('again').addEventListener('click', () => this.h.onRestart());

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
    if (!self.alive) notes.push(`重生中 ${Math.ceil((self.respawnAt - state.tick) / TICK_RATE)}s`);
    if (isInfected(state, self)) notes.push('已感染：攻擊力下降');
    $('status').textContent = notes.join(' · ');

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
    el.innerHTML = '';

    const actives = self.loadout.actives;
    actives.forEach((a, i) => {
      const card = CARDS_BY_ID.get(a.id);
      const readyAt = self.activeReadyAt[a.id] ?? 0;
      const cooling = state.tick < readyAt;

      const div = document.createElement('div');
      div.className = 'cardchip' + (cooling ? ' cooling' : '');
      const left = cooling ? Math.ceil((readyAt - state.tick) / TICK_RATE) : null;
      div.innerHTML =
        `<span class="key">${i + 1}</span>${card.name}` +
        (a.stacks > 1 ? ` ×${a.stacks}` : '') +
        (cooling ? `<br><small>${left}s</small>` : '');

      // 手機沒有數字鍵，所以晶片本身就是技能鍵
      div.addEventListener('pointerdown', (ev) => {
        ev.preventDefault();
        div.classList.add('pressed');
        navigator.vibrate?.(10);
        this.h.onUseCard?.(a.id);
      });
      const release = () => div.classList.remove('pressed');
      div.addEventListener('pointerup', release);
      div.addEventListener('pointercancel', release);
      div.addEventListener('pointerleave', release);

      el.appendChild(div);
    });

    // 被動卡也顯示出來，讓玩家知道自己拿了什麼
    for (const [id, n] of Object.entries(self.cards)) {
      const card = CARDS_BY_ID.get(id);
      if (!card || card.kind !== 'passive') continue;
      const div = document.createElement('div');
      div.className = 'cardchip';
      div.innerHTML = `${card.name}${n > 1 ? ` ×${n}` : ''}`;
      el.appendChild(div);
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

    const range = PLAYER.attackRange + self.loadout.rangeBonus;
    const canHit = playable && hasTargetInArc(state, self, range);
    attack.classList.toggle('ready', canHit);

    let canQuiz = false;
    if (playable) {
      const reach = QUIZ.interactRadius + currentRadius(self);
      for (const s of state.stations) {
        if (s.occupiedBy) continue;
        if (state.tick < (s.cooldown.get(self.id) ?? 0)) continue;
        if (Math.hypot(s.x - self.x, s.z - self.z) <= reach) {
          canQuiz = true;
          break;
        }
      }
    }
    interact.classList.toggle('ready', canQuiz);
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
          const rare = card.rarity === 'rare' ? '<span class="rare">稀有</span>' : '';
          btn.innerHTML =
            `<div class="name"><span class="num">${i + 1}</span> ${card.name}${rare}</div>` +
            `<div class="know">${card.knowledge}</div>` +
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
    this.explainTimer = setTimeout(() => $('explain').classList.add('hidden'), 6500);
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
    $('explain').classList.add('hidden');
    $('quiz').classList.add('hidden');
    $('pick').classList.add('hidden');
    this.shownQuestionId = null;
    this.shownPickCount = -1;
  }
}

export { QUIZ };
