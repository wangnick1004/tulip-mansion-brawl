/**
 * 進入點：把模擬核心、畫面、HUD 與輸入接起來。
 *
 * 固定步長迴圈：畫面幀率可以浮動，模擬永遠是每秒 20 tick。
 * 這確保畫面快慢不會影響遊戲結果，也是可重現性的前提。
 */

import { Match } from './sim/match.js';
import { Scene } from './render/scene.js';
import { Hud, interactBlockReason } from './render/hud.js';
import { InputController } from './input/keyboard.js';
import { TouchController, isTouchDevice } from './input/touch.js';
import { DT } from './sim/constants.js';
import questionBank from '../data/questions.json';

const SELF_ID = 'you';
const questions = questionBank.questions;

const canvas = document.getElementById('view');
const scene = new Scene(canvas);

// 先把 Blender 模型載進來再開始。載入失敗不會擋住遊戲，
// scene.js 會自動退回方塊暫代版。
await scene.loadAssets();

let match = null;
let input = null;
/** 這一幀真人要送出的指令，會被 HUD 的按鈕覆寫 */
let override = { answer: null, pick: null, use: null };

/**
 * 操作方式：觸控裝置用搖桿與按鍵，其餘用鍵盤滑鼠。
 * 兩者都只是「指令來源」，產生的指令格式完全相同。
 */
const touchMode = isTouchDevice();

const hud = new Hud({
  onAnswer: (displayIndex) => {
    override.answer = displayIndex;
  },
  onPick: (index) => {
    override.pick = index;
  },
  onUseCard: (cardId) => {
    override.use = cardId;
  },
  onRestart: () => startMatch(),
});

/*
 * iOS Safari 從 iOS 10 起不理會 viewport 的 user-scalable=no（為了無障礙），
 * 所以連點攻擊鍵會觸發「點兩下放大」，兩指誤觸會整頁縮放，遊戲畫面就跑掉了。
 * CSS 的 touch-action 擋住大部分情況，這裡再把 Safari 專有的手勢事件擋掉。
 */
for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
  document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
}
document.addEventListener('dblclick', (e) => e.preventDefault(), { passive: false });

if (touchMode) {
  document.getElementById('touch-ui').classList.remove('hidden');
  document.body.classList.add('touch');
  updateRotateHint();
  addEventListener('resize', updateRotateHint);
  addEventListener('orientationchange', updateRotateHint);
}

/** 開場的操作提示，6 秒後淡出 */
let hintTimers = [];
function showTouchHint() {
  const el = document.getElementById('touch-hint');
  for (const t of hintTimers) clearTimeout(t);
  hintTimers = [];

  el.classList.remove('hidden', 'fading');
  hintTimers.push(setTimeout(() => el.classList.add('fading'), 6000));
  hintTimers.push(setTimeout(() => el.classList.add('hidden'), 6700));
}

/** 直式時提示轉橫。只是建議，不擋住遊戲。 */
function updateRotateHint() {
  const el = document.getElementById('rotate-hint');
  const portrait = innerHeight > innerWidth;
  el.classList.toggle('hidden', !portrait);
}

function startMatch(seed = Math.floor(Math.random() * 1e9)) {
  match = new Match({
    seed,
    questions,
    humans: [{ id: SELF_ID, name: '你' }],
  });
  if (!input) {
    input = touchMode
      ? new TouchController(canvas, {
          stick: document.getElementById('stick'),
          knob: document.getElementById('knob'),
          attack: document.getElementById('btn-attack'),
          interact: document.getElementById('btn-interact'),
        })
      : new InputController(canvas, scene);
  }
  override = { answer: null, pick: null, use: null };
  scene.effects.reset();
  hud.reset();
  if (touchMode) showTouchHint();
  console.info(`[對局] 種子 ${seed}（同一個種子加上相同操作會得到完全相同的結果）`);
}

startMatch();

let last = performance.now();
let accumulator = 0;

function frame(now) {
  requestAnimationFrame(frame);

  const dt = Math.min((now - last) / 1000, 0.25); // 分頁切回來時不要暴衝
  last = now;

  const state = match.state;
  const self = state.players.find((p) => p.id === SELF_ID);

  if (state.status === 'running') {
    accumulator += dt;
    while (accumulator >= DT) {
      accumulator -= DT;

      const cmd = input.poll(self, self?.loadout.actives ?? []);

      // 按了答題卻不會成功時，告訴玩家為什麼（模擬核心只會安靜地忽略）
      if (cmd.interact && self) {
        const why = interactBlockReason(state, self);
        if (why) hud.toast(why);
      }
      if (override.answer !== null) {
        cmd.answer = override.answer;
        override.answer = null;
      }
      if (override.pick !== null) {
        cmd.pick = override.pick;
        override.pick = null;
      }
      if (override.use !== null) {
        cmd.use = override.use;
        override.use = null;
      }
      match.setCommand(SELF_ID, cmd);
      match.tick();

      handleEvents(match.state);
    }
  }

  scene.sync(match.state, SELF_ID, dt);
  hud.update(match.state, SELF_ID);
  scene.render();
}

/** 把模擬產生的事件轉成畫面回饋 */
function handleEvents(state) {
  // 揮擊、命中、擊倒的特效
  scene.effects.handleEvents(state, SELF_ID);

  for (const e of state.events) {
    if (e.type === 'quiz_wrong' && e.playerId === SELF_ID) {
      // 答錯一定要看到解說與出處，這是學習的核心
      hud.showExplain(state, e.questionId, e.chosen, e.timedOut);
    }
    // 自己打中人或被打時，手機震一下
    if (e.type === 'hit' && (e.attackerId === SELF_ID || e.targetId === SELF_ID)) {
      buzz(e.attackerId === SELF_ID ? 12 : 22);
    }
  }
}

/**
 * 觸覺回饋。
 *
 * 注意：iOS 的 Safari 不支援 navigator.vibrate，所以 iPhone 上不會震。
 * 按鈕的視覺回饋（縮放、變色、漣漪）才是跨平台都有效的那一層。
 */
function buzz(ms) {
  if (!touchMode) return;
  // 使用者還沒碰過畫面時瀏覽器會拒絕震動並在 console 報錯（例如開場站著被打）
  if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
  navigator.vibrate?.(ms);
}

requestAnimationFrame(frame);

// 方便在 console 裡檢查狀態與除錯
globalThis.__game = {
  get state() {
    return match.state;
  },
  scene,
  restart: startMatch,
};
