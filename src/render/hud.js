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
  spinTargets,
  shotAim,
} from '../sim/simulation.js';
import { CARDS_BY_ID, describeCard } from '../sim/cards.js';
import { TICK_RATE, QUIZ, SPIN, POLLEN, PLAYER, CATCHUP } from '../sim/constants.js';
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
    // 被動技能：平常只顯示一顆小按鈕，點了才展開清單，再點一次收起
    $('passive-btn').addEventListener('click', () => this.togglePassives());
    $('passive-list').addEventListener('click', () => this.togglePassives(false));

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

    // 鍵盤也能答題與選卡（1–4）；在輸入框打字時不算
    addEventListener('keydown', (e) => {
      if (isTyping(e)) return;
      const n = Number(e.key);
      if (!Number.isInteger(n) || n < 1 || n > 4) return;
      if (!$('quiz').classList.contains('hidden')) this.h.onAnswer(n - 1);
      else if (!$('pick').classList.contains('hidden')) this.h.onPick(n - 1);
    });
  }

  update(state, selfId) {
    const self = state.players.find((p) => p.id === selfId);
    if (!self) return;

    // 計時：無盡模式沒有時間限制，不顯示倒數
    $('timer').classList.toggle('hidden', !!state.endless);
    if (!state.endless) {
      const s = secondsLeft(state);
      $('timer').textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    }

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

  togglePassives(open) {
    const list = $('passive-list');
    const show = open ?? list.classList.contains('hidden');
    list.classList.toggle('hidden', !show);
    $('passives').classList.toggle('open', show);
    $('passive-btn').setAttribute('aria-expanded', String(show));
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

      /*
       * 被動卡不放在技能列：卡一多就把整個畫面蓋住（第十二輪回饋）。
       * 改成排名左邊一顆收起來的按鈕，點了才展開。
       */
      const list = $('passive-list');
      list.innerHTML = '';
      let total = 0;
      for (const [id, n] of passives) {
        const card = CARDS_BY_ID.get(id);
        total += n;
        const row = document.createElement('div');
        row.className = 'prow';
        row.innerHTML =
          `<b>${card.name}${n > 1 ? ` ×${n}` : ''}</b>` + `<small>${describeCard(card).short}</small>`;
        list.appendChild(row);
      }
      $('passives').classList.toggle('hidden', passives.length === 0);
      $('passive-btn').innerHTML = `🛡 被動 <b>${total}</b><span class="caret">▾</span>`;
      if (passives.length === 0) this.togglePassives(false);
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

    // 旋風與花粉：冷卻用按鈕上的扇形遮罩表示；旋風打得到人時發亮
    this.updateMove($('btn-spin'), state, self.spinReadyAt, SPIN.cooldownTicks,
      playable && spinTargets(state, self) > 0);
    this.updateMove($('btn-shoot'), state, self.shotReadyAt, POLLEN.cooldownTicks,
      playable && !!shotAim(state, self));
    this.updateMove($('mv-spin'), state, self.spinReadyAt, SPIN.cooldownTicks,
      playable && spinTargets(state, self) > 0);
    this.updateMove($('mv-shoot'), state, self.shotReadyAt, POLLEN.cooldownTicks,
      playable && !!shotAim(state, self));
  }

  /**
   * 第一名在哪。
   * 第一名在畫面外：畫面邊緣出現一個箭頭指過去；在畫面內：頭上一個「第 1 名」標籤。
   * 自己就是第一名、或大家都還沒有球根時不顯示。
   * @param {(p: object) => {x: number, y: number, behind: boolean}} project 世界 → 畫面
   */
  /**
   * 每個角色頭上的名字。第一名（懸賞對象）前面加 👑，自己用強調色。
   * @param {(p: object) => {x: number, y: number, behind: boolean}} project
   */
  updateNames(state, selfId, project) {
    const layer = $('names');
    if (!this.nameEls) this.nameEls = [];
    while (this.nameEls.length < state.players.length) {
      const el = document.createElement('div');
      el.className = 'pname';
      layer.appendChild(el);
      this.nameEls.push(el);
    }
    const W = innerWidth;
    const H = innerHeight;
    this.nameEls.forEach((el, i) => {
      const p = state.players[i];
      if (!p || !p.alive) {
        el.style.display = 'none';
        return;
      }
      const pos = project(p);
      if (pos.behind || pos.x < -40 || pos.x > W + 40 || pos.y < -20 || pos.y > H + 20) {
        el.style.display = 'none';
        return;
      }
      const label = `${p.id === state.bountyId ? '👑 ' : ''}${p.id === selfId ? '你' : p.name}`;
      if (el.textContent !== label) el.textContent = label;
      const cls = `pname${p.id === selfId ? ' self' : ''}${p.isBot ? ' bot' : ''}`;
      if (el.className !== cls) el.className = cls;
      el.style.display = 'block';
      el.style.transform = `translate(${pos.x.toFixed(1)}px, ${(pos.y + 6).toFixed(1)}px) translate(-50%, -100%)`;
    });
  }

  updateLeader(state, selfId, project) {
    const el = $('leader-mark');
    const top = leaderboard(state)[0];
    const leader = top && state.players.find((p) => p.id === top.id);
    if (!leader || leader.id === selfId || !leader.alive || top.bulbs === 0 ||
        state.status !== 'running') {
      el.classList.add('hidden');
      return;
    }

    const W = innerWidth;
    const H = innerHeight;
    const pos = project(leader);
    const label = `第 1 名 ${leader.name} · ${top.bulbs}`;
    if ($('leader-name').textContent !== label) $('leader-name').textContent = label;
    el.classList.remove('hidden');

    // 邊界留給上方的計時列與排行榜、下方的按鍵
    const inset = { l: 70, r: 70, t: 76, b: 40 };
    const inside = !pos.behind && pos.x > inset.l && pos.x < W - inset.r &&
      pos.y > inset.t && pos.y < H - inset.b;

    el.classList.toggle('onscreen', inside);
    if (inside) {
      el.style.transform = `translate(${pos.x}px, ${pos.y - 14}px) translate(-50%, -100%)`;
      return;
    }

    // 從畫面中心往第一名的方向畫一條線，停在內縮的邊框上
    const cx = W / 2;
    const cy = H / 2;
    let dx = pos.x - cx;
    let dy = pos.y - cy;
    if (pos.behind) {
      dx = -dx;
      dy = -dy;
    }
    const hw = W / 2 - inset.l;
    const hh = H / 2 - inset.t;
    const k = Math.min(hw / Math.max(1e-6, Math.abs(dx)), hh / Math.max(1e-6, Math.abs(dy)));
    let x = cx + dx * k;
    const y = cy + dy * k;
    // 手機右下角是攻擊鍵群（右上是排行榜）：箭頭落在按鍵那一區時，改放在按鍵的左邊
    if (document.body.classList.contains('touch')) {
      const zone = this.buttonZone();
      const half = el.offsetWidth / 2;
      if (zone && x + half > zone.left - 12 && y > zone.top - 16) x = zone.left - 12 - half;
    }
    const deg = (Math.atan2(dy, dx) * 180) / Math.PI + 90; // 箭頭預設朝上
    el.style.setProperty('--rot', `${deg.toFixed(0)}deg`);
    el.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
  }

  /** 手機攻擊鍵群佔用的範圍（取所有按鈕的外框聯集），螢幕尺寸變了才重算 */
  buttonZone() {
    const key = `${innerWidth}x${innerHeight}`;
    if (this.zoneKey !== key) {
      this.zoneKey = key;
      let left = Infinity;
      let top = Infinity;
      for (const b of document.querySelectorAll('#touch-ui button')) {
        const r = b.getBoundingClientRect();
        if (r.width === 0) continue;
        left = Math.min(left, r.left);
        top = Math.min(top, r.top);
      }
      this.zone = Number.isFinite(left) ? { left, top } : null;
    }
    return this.zone;
  }

  updateMove(el, state, readyAt, cooldown, hasTarget) {
    if (!el) return;
    const left = Math.max(0, readyAt - state.tick);
    const frac = left / cooldown;
    el.style.setProperty('--cd', frac.toFixed(3));
    el.classList.toggle('cooling', left > 0);
    el.classList.toggle('ready', left === 0 && hasTarget);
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
      const pickLeft = Math.max(0, Math.ceil((quiz.endsAt - state.tick) / TICK_RATE));
      $('pick-timer').textContent = Number.isFinite(pickLeft)
        ? `慢慢看，還有 ${pickLeft} 秒${pickLeft <= 10 ? '（時間到自動拿第 1 張）' : ''}`
        : '';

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

/**
 * 進入遊戲前的說明。
 *
 * 數字（時間、冷卻、選卡時限）一律從 constants.js 取，改平衡時說明不會過時。
 */
export function renderIntro() {
  const sec = (t) => Math.round(t / TICK_RATE);
  $('intro-lead').textContent =
    '你是一朵鬱金香。打開網址就和線上的人一起玩，隨時加入、沒有時間限制——比誰的球根最多。';

  const items = [
    {
      icon: 'grow',
      title: '撿球根長大',
      body: '走過地上的球根就會撿起來：身體變大、血變多。' +
        `被擊倒會掉${dropText(PLAYER.bulbDropRatio)}的球根，${sec(PLAYER.respawnTicks)} 秒後重生；主動技能會保留。`,
    },
    {
      icon: 'fight',
      title: '三種攻擊',
      body:
        '<b>揮擊</b>：打前方扇形，身邊有人會自動轉過去打。<br>' +
        `<b>花瓣旋風</b>：打身邊一整圈，每 ${sec(SPIN.cooldownTicks)} 秒一次。<br>` +
        '<b>花粉彈</b>：遠距離、自動瞄準，會被牆擋住。',
    },
    {
      icon: 'quiz',
      title: '答題換技能',
      body:
        '走到<b>發亮的問答台</b>按「答題」。答對拿球根，' +
        `再從三張技能卡挑一張（有 ${sec(QUIZ.pickTicks)} 秒慢慢選，答題時不會被打）。` +
        '答錯會告訴你正確答案與原因。',
    },
    {
      icon: 'bug',
      title: '小心蚜蟲',
      body: '被蚜蟲碰到會感染病毒：攻擊變弱、花瓣出現條紋。' +
        '白色和黃色的花被感染也看不出來——這就是 TBV 難防的原因。',
    },
    {
      icon: 'grow',
      title: '第一名有懸賞',
      body:
        `球根最多的人頭上有 👑，擊倒他可以直接拿走他 ${Math.round(CATCHUP.bountyBonusRatio * 100)}% 的球根。` +
        `超過 ${CATCHUP.wiltAbove} 顆會慢慢凋謝、掉在腳邊——沒有人能一直稱霸。`,
    },
  ];
  $('intro-body').innerHTML = items
    .map((it) => `<div class="intro-card"><i class="ico ${it.icon}"></i>` +
      `<h3>${it.title}</h3><p>${it.body}</p></div>`)
    .join('');

  $('intro-touch').innerHTML =
    '<b>左半邊拖曳</b>移動 · 右下角：<b>揮擊</b>、<b>旋風</b>、<b>花粉</b>、<b>答題</b> · 拿到的技能出現在花粉鍵左邊，點一下發動';
  $('intro-desk').innerHTML =
    '<b>WASD</b> 移動 · <b>滑鼠</b>瞄準 · <b>左鍵</b>揮擊 · <b>右鍵</b>花粉彈 · <b>Q</b> 旋風 · ' +
    '<b>E</b> 答題 · <b>1/2/3</b> 技能';
}

/** 使用者正在輸入框打字（名字、聊天），遊戲按鍵不該反應 */
export function isTyping(e) {
  const t = e.target;
  return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
}

/** 掉落比例的白話說法 */
function dropText(r) {
  if (Math.abs(r - 1 / 3) < 0.01) return '三分之一';
  if (Math.abs(r - 0.5) < 0.01) return '一半';
  if (Math.abs(r - 0.25) < 0.01) return '四分之一';
  return `${Math.round(r * 100)}%`;
}
