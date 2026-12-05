/**
 * 進入點：把模擬核心、畫面、HUD 與輸入接起來。
 *
 * 固定步長迴圈：畫面幀率可以浮動，模擬永遠是每秒 20 tick。
 * 這確保畫面快慢不會影響遊戲結果，也是可重現性的前提。
 */

import { Match } from './sim/match.js';
import { Scene } from './render/scene.js';
import { Hud, interactBlockReason, renderIntro } from './render/hud.js';
import { InputController } from './input/keyboard.js';
import { TouchController, isTouchDevice } from './input/touch.js';
import { DT, TICK_RATE, MATCH_TICKS, LOW_HP_RATIO } from './sim/constants.js';
import { Sfx } from './render/audio.js';
import { Music } from './render/music.js';
import { leaderboard } from './sim/simulation.js';
import { CARDS_BY_ID, describeCard } from './sim/cards.js';
import { NetClient, DEFAULT_SERVER } from './net/client.js';
import { cleanName, cleanText, NAME_MAX, CHAT_MAX } from './net/protocol.js';
import { randomName } from './net/names.js';
import { emptyCommand } from './sim/simulation.js';
import questionBank from '../data/questions.json';

/** 單機練習時自己的 id；線上時由伺服器指定 */
const OFFLINE_ID = 'you';
let SELF_ID = OFFLINE_ID;
const questions = questionBank.questions;

const canvas = document.getElementById('view');

/* ── 音效 ── 瀏覽器規定要先有使用者操作才能出聲，所以第一次點擊時喚醒 */
const sfx = new Sfx();
const soundBtn = document.getElementById('sound');
function renderSoundBtn() {
  soundBtn.textContent = sfx.enabled ? '🔊' : '🔇';
  soundBtn.setAttribute('aria-label', sfx.enabled ? '關閉音效' : '開啟音效');
}
renderSoundBtn();
soundBtn.addEventListener('click', () => {
  sfx.unlock();
  sfx.setEnabled(!sfx.enabled);
  renderSoundBtn();
});
/* ── 背景音樂 ── 🎵 單獨開關；🔇 會連音樂一起關 */
const music = new Music();
const musicBtn = document.getElementById('music');
function renderMusicBtn() {
  musicBtn.classList.toggle('off', !music.enabled);
  musicBtn.setAttribute('aria-label', music.enabled ? '關閉音樂' : '開啟音樂');
}
renderMusicBtn();
musicBtn.addEventListener('click', () => {
  sfx.unlock();
  music.setEnabled(!music.enabled);
  renderMusicBtn();
});
const lowHp = document.getElementById('low-hp');
addEventListener('pointerdown', () => sfx.unlock(), { once: true, capture: true });
addEventListener('touchstart', () => sfx.unlock(), { once: true, capture: true, passive: true });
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

/* ── 全螢幕 ──
 *
 * 實機回饋：「瀏覽器玩視野只有這麼大」。手機瀏覽器的網址列與分頁列會吃掉大半高度。
 *  - iPhone：Safari 不開放網頁全螢幕，唯一的辦法是「加入主畫面」後從圖示開啟。
 *    所以在 Safari 裡玩時，開場提示多一行教學（最多提示三次，不一直嘮叨）。
 *  - Android：可以用 Fullscreen API，第一次觸碰畫面時直接進入全螢幕。
 */
const isIOS =
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone =
  navigator.standalone === true ||
  matchMedia('(display-mode: standalone)').matches ||
  matchMedia('(display-mode: fullscreen)').matches;

function maybeShowHomeScreenTip() {
  const tip = document.getElementById('a2hs-tip');
  if (!tip) return;
  let shown = 0;
  try {
    shown = Number(localStorage.getItem('a2hsTipShown') ?? 0);
  } catch {
    // 私密瀏覽可能不能用 localStorage，那就每次都提示
  }
  const show = touchMode && isIOS && !isStandalone && shown < 3;
  tip.classList.toggle('hidden', !show);
  if (show) {
    try {
      localStorage.setItem('a2hsTipShown', String(shown + 1));
    } catch {
      /* 同上 */
    }
  }
}

if (touchMode && !isIOS && !isStandalone && document.fullscreenEnabled) {
  const enterFullscreen = () => {
    document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});
  };
  addEventListener('touchend', enterFullscreen, { once: true });
}

/** 開場的操作提示，6 秒後淡出 */
let hintTimers = [];
function showTouchHint() {
  const el = document.getElementById('touch-hint');
  maybeShowHomeScreenTip();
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
    humans: [{ id: OFFLINE_ID, name: playerName || '你' }],
    endless: true,
  });
  if (!input) {
    input = touchMode
      ? new TouchController(canvas, {
          stick: document.getElementById('stick'),
          knob: document.getElementById('knob'),
          attack: document.getElementById('btn-attack'),
          interact: document.getElementById('btn-interact'),
          spin: document.getElementById('btn-spin'),
          shoot: document.getElementById('btn-shoot'),
        })
      : new InputController(canvas, scene);
  }
  override = { answer: null, pick: null, use: null };
  scene.effects.reset();
  hud.reset();
  if (touchMode && !paused) showTouchHint();
  console.info(`[對局] 種子 ${seed}（同一個種子加上相同操作會得到完全相同的結果）`);
}

/*
 * 進入遊戲前先看說明。說明開著的時候遊戲暫停（單機版，暫停不影響別人）；
 * 遊戲中按右上角的 ? 可以再打開。
 */
let paused = true;
renderIntro();
const intro = document.getElementById('intro');
function openIntro() {
  paused = true;
  intro.classList.remove('hidden');
}
function closeIntro() {
  intro.classList.add('hidden');
  paused = false;
  if (touchMode && !introSeen) showTouchHint();
  introSeen = true;
}
let introSeen = false;
document.getElementById('intro-go').addEventListener('click', () => {
  sfx.unlock();
  applyName(nameInput.value);
  closeIntro();
  if (!net || netState === 'offline') {
    roomTry = 0;
    goOnline();
  }
});

/* ── 線上房間 ──
 *
 * 實機回饋：「點擊入遊戲連結就可以跟其他人一起玩」。
 * 打開網址就連上同一個房間（網址可以帶 ?room=xxx 開私人房間）。
 * 連不上伺服器時自動退回單機，跟電腦玩，不會卡在讀取畫面。
 */
const params = new URLSearchParams(location.search);
const baseRoom = (params.get('room') ?? 'main').replace(/[^a-zA-Z0-9-]/g, '').slice(0, 20) || 'main';
let roomTry = 0;
let net = null;
let netState = 'offline';
const netBadge = document.getElementById('net');

function goOnline() {
  const room = roomTry === 0 ? baseRoom : `${baseRoom}-${roomTry + 1}`;
  net = new NetClient({
    server: params.get('server') ?? DEFAULT_SERVER,
    room,
    name: playerName || '玩家',
    questions,
    onWelcome: (m) => {
      chatLog.innerHTML = '';
      for (const entry of m.chat) addChat(entry, false);
      scene.effects.reset();
      hud.reset();
    },
    onChat: (entry) => addChat(entry, true),
    onChatClear: () => {
      chatLog.innerHTML = '';
      addChat({ id: null, text: '聊天室已清空（每兩小時清一次）' }, true);
    },
    onStatus: (st) => {
      const text = {
        connecting: '連線中…',
        online: '線上',
        reconnecting: '重新連線中…',
        offline: '單機練習',
        full: '房間已滿',
      }[st];
      netState = st;
      netBadge.textContent = text;
      netBadge.dataset.state = st;
      if (st === 'full' && roomTry < 5) {
        // 這間滿了，換下一間
        roomTry++;
        goOnline();
      } else if (st === 'offline' || st === 'full') {
        hud.toast('連不上線上房間，先跟電腦練習');
        document.body.classList.remove('online');
      } else if (st === 'online') {
        document.body.classList.add('online');
        hud.toast(`已進入線上花園${room === 'main' ? '' : `（${room}）`}`);
      }
    },
  });
  net.connect();
}

/* ── 名字 ── */
let playerName = '';
try {
  playerName = cleanName(localStorage.getItem('tulipName') ?? '');
} catch {
  /* 私密瀏覽 */
}
// 第一次來：先送一個有點荒謬的名字，開始畫面和遊戲中都可以改
if (!playerName) {
  playerName = randomName();
  saveName(playerName);
}
const nameInput = document.getElementById('name-input');
nameInput.maxLength = NAME_MAX;
nameInput.value = playerName;
const renameLabel = document.getElementById('rename-label');
renameLabel.textContent = playerName;

function saveName(name) {
  try {
    localStorage.setItem('tulipName', name);
  } catch {
    /* 私密瀏覽 */
  }
}

/** 改名字：線上通知伺服器，單機直接改自己的角色 */
function applyName(raw) {
  const name = cleanName(raw);
  if (!name || name === playerName) return false;
  playerName = name;
  saveName(name);
  nameInput.value = name;
  renameLabel.textContent = name;
  if (net) net.setName(name);
  const me = match.state.players.find((p) => p.id === OFFLINE_ID);
  if (me) me.name = name;
  return true;
}

/* ── 邀請朋友：複製網址，手機直接叫出分享選單 ── */
document.getElementById('invite').addEventListener('click', async () => {
  const url = new URL(location.href);
  url.search = baseRoom === 'main' ? '' : `?room=${baseRoom}`;
  const link = url.toString();
  try {
    if (navigator.share && touchMode) {
      await navigator.share({ title: '鬱金香豪宅大亂鬥', text: '一起來玩！', url: link });
    } else {
      await navigator.clipboard.writeText(link);
      hud.toast('已複製連結，貼給朋友就能一起玩');
    }
  } catch {
    /* 使用者取消分享 */
  }
});

/* ── 聊天室 ── */
const chatLog = document.getElementById('chat-log');
const chatBox = document.getElementById('chat-box');
const chatInput = document.getElementById('chat-input');
chatInput.maxLength = CHAT_MAX;
let chatOpen = false;
/** 聊天框也拿來改名字：同一個輸入框，送出時改的是名字而不是聊天 */
let renaming = false;

function addChat(entry, fresh) {
  const row = document.createElement('div');
  row.className = entry.id ? 'msg' : 'msg sys';
  if (entry.id) {
    const who = document.createElement('b');
    who.textContent = entry.id === (net?.selfId ?? SELF_ID) ? '你' : entry.name;
    row.append(who, document.createTextNode(`：${entry.text}`));
  } else {
    row.textContent = entry.text;
  }
  chatLog.append(row);
  // 手機畫面矮，最多同時顯示四則，不要一路長到搖桿區
  const keep = innerHeight < 500 ? 4 : 6;
  while (chatLog.children.length > keep) chatLog.firstChild.remove();
  // 幾秒後淡出，不擋畫面；打開聊天框時全部顯示
  if (fresh) {
    row.classList.add('fresh');
    setTimeout(() => row.classList.remove('fresh'), 9000);
    if (entry.id && entry.id !== SELF_ID && sfx.ready()) sfx.chatPing?.();
  }
}

function openChat(rename = false) {
  if (!rename && !net?.online) {
    hud.toast('聊天室要連上線上房間才能用');
    return;
  }
  chatOpen = true;
  renaming = rename;
  chatBox.classList.toggle('renaming', rename);
  chatInput.maxLength = rename ? NAME_MAX : CHAT_MAX;
  chatInput.placeholder = rename ? `新名字（最多 ${NAME_MAX} 個字，Enter 確定）` : '說點什麼…（Enter 送出）';
  chatInput.value = rename ? playerName : '';
  document.body.classList.add('chatting');
  chatBox.classList.remove('hidden');
  chatInput.focus();
  if (rename) chatInput.select();
}
function closeChat() {
  chatOpen = false;
  renaming = false;
  chatInput.value = '';
  document.body.classList.remove('chatting');
  chatBox.classList.add('hidden');
  chatInput.blur();
}
function sendChat(text) {
  const t = cleanText(text, CHAT_MAX);
  if (t) net?.sendChat(t);
}
document.getElementById('chat-btn').addEventListener('click', () => (chatOpen && !renaming ? closeChat() : openChat()));
document.getElementById('rename-btn').addEventListener('click', () => (chatOpen && renaming ? closeChat() : openChat(true)));
chatBox.addEventListener('submit', (e) => {
  e.preventDefault();
  if (renaming) {
    if (applyName(chatInput.value) && !net?.online) hud.toast(`你現在叫「${playerName}」`);
  } else {
    sendChat(chatInput.value);
  }
  closeChat();
});
document.getElementById('chat-close').addEventListener('click', closeChat);
// 點遊戲畫面就收起聊天框
canvas.addEventListener('pointerdown', () => {
  if (chatOpen) closeChat();
  hud.togglePassives(false);
});
for (const b of document.querySelectorAll('#chat-quick button:not(#chat-close)')) {
  b.addEventListener('click', () => {
    sendChat(b.textContent);
    closeChat();
  });
}
addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !chatOpen && !paused && document.activeElement === document.body) {
    e.preventDefault();
    openChat();
  } else if (e.key === 'Escape' && chatOpen) {
    closeChat();
  }
});
document.getElementById('help').addEventListener('click', openIntro);

startMatch();

let last = performance.now();
let accumulator = 0;

function frame(now) {
  requestAnimationFrame(frame);

  const dt = Math.min((now - last) / 1000, 0.25); // 分頁切回來時不要暴衝
  last = now;

  const online = !!net?.online;
  const state = online ? net.state : match.state;
  SELF_ID = online ? net.selfId : OFFLINE_ID;
  const self = state.players.find((p) => p.id === SELF_ID);

  // 單機：說明開著時暫停。線上：世界不會停，說明開著時只是站著不動
  if (state.status === 'running' && (online || !paused)) {
    accumulator += dt;
    while (accumulator >= DT) {
      accumulator -= DT;

      let cmd;
      if (paused || chatOpen) {
        cmd = emptyCommand();
        if (self) {
          cmd.ax = self.ax;
          cmd.az = self.az;
        }
      } else {
        cmd = input.poll(self, self?.loadout.actives ?? []);
      }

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
      if (online) {
        net.sendCommand(cmd);
      } else {
        match.setCommand(SELF_ID, cmd);
        match.tick();
        handleEvents(match.state);
      }
    }
  }
  // 線上：伺服器送來的快照依序套上，每一份的事件都要處理（特效、音效）
  if (online) net.drain((st) => handleEvents(st));
  if (online) {
    const humans = state.players.filter((p) => !p.isBot).length;
    const label = `線上 · ${humans} 人`;
    if (netBadge.textContent !== label) netBadge.textContent = label;
  }

  // 背景音樂：進行中才播；自己是第一名或快倒下時變緊張
  if (sfx.ctx) {
    music.attach(sfx.ctx, sfx.noise);
    const tense = !!self && (state.bountyId === SELF_ID || (self.alive && self.hp <= self.maxHp * LOW_HP_RATIO));
    music.update(state.status === 'running' && (online || !paused) && sfx.enabled && music.enabled, tense);
  }
  // 血量低：畫面四周泛紅
  lowHp.classList.toggle('on', !!self?.alive && state.status === 'running' && self.hp <= self.maxHp * LOW_HP_RATIO);

  scene.sync(state, SELF_ID, dt);
  hud.update(state, SELF_ID);
  hud.updateLeader(state, SELF_ID, (p) => scene.playerScreenPos(p));
  hud.updateNames(state, SELF_ID, (p) => scene.playerScreenPos(p));
  scene.render();
}

/** 把模擬產生的事件轉成畫面回饋 */
function handleEvents(state) {
  // 揮擊、命中、擊倒的特效
  scene.effects.handleEvents(state, SELF_ID);
  // 角色動畫（揮擊前傾、旋風轉圈、被打閃紅、倒下、重生）
  scene.onEvents(state, SELF_ID);
  sfx.handleEvents(state, SELF_ID);

  // 有時間限制的對局：最後十秒每秒滴答一聲
  const left = Math.ceil((MATCH_TICKS - state.tick) / TICK_RATE);
  if (!state.endless && left <= 10 && left > 0 && state.tick % TICK_RATE === 0 && sfx.ready()) sfx.tick(left <= 3);

  for (const e of state.events) {
    if (e.type === 'match_end' && sfx.ready()) {
      sfx.fanfare(leaderboard(state)[0]?.id === SELF_ID);
    }
  }

  for (const e of state.events) {
    if (e.type === 'quiz_wrong' && e.playerId === SELF_ID) {
      // 答錯一定要看到解說與出處，這是學習的核心
      hud.showExplain(state, e.questionId, e.chosen, e.timedOut);
    }
    if (e.type === 'bounty_new' && e.playerId === SELF_ID) {
      hud.toast('👑 你是第一名！擊倒你的人會搶走你的球根，小心');
    }
    // 自己發動技能時，用一句話說它做了什麼（實機回饋：不知道技能有什麼用）
    if (e.type === 'active' && e.playerId === SELF_ID) {
      const card = CARDS_BY_ID.get(e.cardId);
      if (card) hud.toast(`${card.name}：${describeCard(card).short}`);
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
    return net?.online ? net.state : match.state;
  },
  get net() {
    return net;
  },
  scene,
  music,
  sfx,
  restart: startMatch,
};
