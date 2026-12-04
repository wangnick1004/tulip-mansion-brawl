/**
 * 音效：全部用 Web Audio API 即時合成，沒有任何音檔。
 *
 * 好處：不用下載、不會有版權問題、載入時間是零；每個音效都是幾個振盪器加上
 * 一段濾波過的雜訊，參數就寫在下面，要改音色直接改數字。
 *
 * 規則
 *  - 瀏覽器要求「使用者先點過畫面」才能出聲，所以在按「開始遊戲」時 unlock()。
 *  - 只播和自己有關、或在自己附近發生的聲音；遠處的打鬥越遠越小聲，太遠就不播，
 *    八個角色同時打架才不會吵成一團。
 *  - 同一種聲音在極短時間內只播一次（例如旋風一次打中三個人）。
 *  - iPhone 的靜音開關打開時，網頁音效會被系統靜音，這是 iOS 的行為。
 */

const STORAGE_KEY = 'tulipSoundOn';

export class Sfx {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.noise = null;
    this.lastPlayed = new Map();
    let saved = null;
    try {
      saved = localStorage.getItem(STORAGE_KEY);
    } catch {
      /* 私密瀏覽 */
    }
    this.enabled = saved !== '0';
  }

  /** 在使用者點擊時呼叫一次，建立並喚醒音訊環境 */
  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.enabled ? 0.55 : 0;
      // 壓縮器：很多聲音疊在一起時不會爆音
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.ratio.value = 6;
      this.master.connect(comp).connect(this.ctx.destination);
      this.noise = makeNoiseBuffer(this.ctx);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
  }

  setEnabled(on) {
    this.enabled = on;
    try {
      localStorage.setItem(STORAGE_KEY, on ? '1' : '0');
    } catch {
      /* 私密瀏覽 */
    }
    if (this.master) this.master.gain.setTargetAtTime(on ? 0.55 : 0, this.ctx.currentTime, 0.02);
  }

  /** 同一種聲音的最短間隔（秒），避免一瞬間疊十次 */
  gate(name, gap) {
    const now = this.ctx.currentTime;
    const last = this.lastPlayed.get(name) ?? -1;
    if (now - last < gap) return false;
    this.lastPlayed.set(name, now);
    return true;
  }

  ready() {
    return !!this.ctx && this.enabled && this.ctx.state === 'running';
  }

  /* ── 基本積木 ── */

  /** 一個音：振盪器 + 音量包絡，可以滑音 */
  tone({ type = 'sine', f0, f1 = f0, t = 0, dur = 0.15, vol = 0.3, attack = 0.005 }) {
    const c = this.ctx;
    const start = c.currentTime + t;
    const osc = c.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, start);
    if (f1 !== f0) osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), start + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, start);
    g.gain.exponentialRampToValueAtTime(vol, start + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    osc.connect(g).connect(this.master);
    osc.start(start);
    osc.stop(start + dur + 0.02);
  }

  /** 一段濾波雜訊：揮空、風聲、撞擊的「沙」 */
  hiss({ t = 0, dur = 0.2, vol = 0.3, type = 'bandpass', f0 = 1200, f1 = f0, q = 1 }) {
    const c = this.ctx;
    const start = c.currentTime + t;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    const filter = c.createBiquadFilter();
    filter.type = type;
    filter.Q.value = q;
    filter.frequency.setValueAtTime(f0, start);
    if (f1 !== f0) filter.frequency.exponentialRampToValueAtTime(f1, start + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, start);
    g.gain.exponentialRampToValueAtTime(vol, start + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    src.connect(filter).connect(g).connect(this.master);
    src.start(start, Math.random() * 0.5);
    src.stop(start + dur + 0.02);
  }

  /* ── 遊戲音效 ── */

  /** 聊天室有新訊息：輕輕的兩聲「叮」 */
  chatPing() {
    if (!this.ready() || !this.gate('chat', 0.4)) return;
    this.tone({ type: 'sine', f0: 1320, dur: 0.09, vol: 0.12 });
    this.tone({ type: 'sine', f0: 1760, t: 0.08, dur: 0.12, vol: 0.1 });
  }

  /** 揮擊：短促的「咻」 */
  swing(v = 1) {
    this.hiss({ dur: 0.16, vol: 0.32 * v, f0: 700, f1: 3200, q: 1.4 });
  }

  /** 打中：低沉的「咚」加一點「啪」 */
  hit(v = 1, heavy = false) {
    this.tone({ type: 'sine', f0: heavy ? 180 : 230, f1: 60, dur: 0.16, vol: 0.55 * v });
    this.hiss({ dur: 0.07, vol: 0.35 * v, type: 'highpass', f0: 2200, q: 0.7 });
  }

  /** 自己被打：更悶、更低，帶一點不舒服的方波 */
  hurt() {
    this.tone({ type: 'square', f0: 140, f1: 70, dur: 0.18, vol: 0.18 });
    this.tone({ type: 'sine', f0: 110, f1: 45, dur: 0.22, vol: 0.5 });
  }

  /** 花瓣旋風：往上捲的風聲加上升的哨音 */
  spin(v = 1) {
    this.hiss({ dur: 0.45, vol: 0.4 * v, f0: 400, f1: 2600, q: 2.5 });
    this.tone({ type: 'triangle', f0: 320, f1: 900, dur: 0.4, vol: 0.12 * v, attack: 0.05 });
  }

  /** 花粉彈：「噗」 */
  shoot(v = 1) {
    this.tone({ type: 'sine', f0: 520, f1: 180, dur: 0.12, vol: 0.32 * v });
    this.hiss({ dur: 0.08, vol: 0.18 * v, type: 'lowpass', f0: 1800, q: 0.5 });
  }

  /** 花粉命中：亮晶晶的小和弦 */
  pollenHit(v = 1) {
    this.tone({ type: 'triangle', f0: 1320, dur: 0.12, vol: 0.14 * v });
    this.tone({ type: 'triangle', f0: 1760, t: 0.04, dur: 0.14, vol: 0.12 * v });
  }

  /** 擊倒：重擊加一段下降 */
  knockout() {
    this.tone({ type: 'sine', f0: 160, f1: 40, dur: 0.45, vol: 0.6 });
    this.hiss({ dur: 0.35, vol: 0.35, type: 'lowpass', f0: 1600, f1: 200, q: 0.8 });
    this.tone({ type: 'triangle', f0: 880, t: 0.05, dur: 0.2, vol: 0.12 });
    this.tone({ type: 'triangle', f0: 1320, t: 0.12, dur: 0.25, vol: 0.12 });
  }

  /** 自己被擊倒：往下滑落的三個音 */
  defeated() {
    [523, 392, 262].forEach((f, i) =>
      this.tone({ type: 'triangle', f0: f, f1: f * 0.94, t: i * 0.14, dur: 0.22, vol: 0.22 }),
    );
  }

  /** 撿球根：短短的「叮」，連續撿音會越來越高 */
  pickup(step = 0) {
    const f = 880 * Math.pow(2, Math.min(step, 8) / 12);
    this.tone({ type: 'sine', f0: f, dur: 0.09, vol: 0.16 });
  }

  /** 答對：上行琶音 */
  correct() {
    [523, 659, 784, 1047].forEach((f, i) =>
      this.tone({ type: 'triangle', f0: f, t: i * 0.07, dur: 0.22, vol: 0.2 }),
    );
  }

  /** 答錯：兩聲低沉的「嗯嗯」 */
  wrong() {
    this.tone({ type: 'square', f0: 220, f1: 200, dur: 0.16, vol: 0.12 });
    this.tone({ type: 'square', f0: 175, f1: 150, t: 0.18, dur: 0.26, vol: 0.12 });
  }

  /** 拿到卡片：閃亮的鐘聲 */
  card() {
    [1047, 1319, 1568].forEach((f, i) =>
      this.tone({ type: 'sine', f0: f, t: i * 0.05, dur: 0.5, vol: 0.14 }),
    );
  }

  /** 發動技能：魔法感的上滑 */
  skill() {
    this.tone({ type: 'sawtooth', f0: 300, f1: 1200, dur: 0.25, vol: 0.08 });
    this.tone({ type: 'sine', f0: 600, f1: 1800, dur: 0.3, vol: 0.15 });
  }

  /** 開題：問答台的「叮咚」 */
  quizOpen() {
    this.tone({ type: 'sine', f0: 988, dur: 0.18, vol: 0.18 });
    this.tone({ type: 'sine', f0: 784, t: 0.14, dur: 0.3, vol: 0.18 });
  }

  /** 被蚜蟲感染：嗡嗡聲 */
  infected() {
    this.tone({ type: 'sawtooth', f0: 180, f1: 220, dur: 0.35, vol: 0.08, attack: 0.03 });
    this.tone({ type: 'sawtooth', f0: 186, f1: 230, dur: 0.35, vol: 0.08, attack: 0.03 });
  }

  /** 重生：上升的泡泡音 */
  respawn() {
    this.tone({ type: 'sine', f0: 300, f1: 900, dur: 0.25, vol: 0.2 });
  }

  /** 最後十秒的倒數滴答 */
  tick(last = false) {
    this.tone({ type: 'square', f0: last ? 1320 : 990, dur: 0.05, vol: 0.08 });
  }

  /** 一局結束：小號角 */
  fanfare(win) {
    const notes = win ? [523, 659, 784, 1047, 1319] : [392, 494, 587, 523];
    notes.forEach((f, i) =>
      this.tone({ type: 'triangle', f0: f, t: i * 0.12, dur: i === notes.length - 1 ? 0.6 : 0.16, vol: 0.2 }),
    );
  }

  /* ── 事件對應 ── */

  /**
   * 把模擬事件轉成聲音。每個 tick 呼叫一次。
   * @param {object} state
   * @param {string} selfId
   */
  handleEvents(state, selfId) {
    if (!this.ready()) return;
    const self = state.players.find((p) => p.id === selfId);
    // 依距離決定音量：12 單位外就不播
    const near = (x, z) => {
      if (!self) return 0;
      const d = Math.hypot(x - self.x, z - self.z);
      return d > 12 ? 0 : 1 - (d / 12) * 0.75;
    };

    for (const e of state.events) {
      const mine = e.playerId === selfId;
      switch (e.type) {
        case 'attack': {
          const v = mine ? 1 : near(e.x, e.z) * 0.5;
          if (v > 0 && this.gate(mine ? 'swingMe' : 'swing', mine ? 0.05 : 0.12)) this.swing(v);
          break;
        }
        case 'spin': {
          const v = mine ? 1 : near(e.x, e.z) * 0.6;
          if (v > 0 && this.gate('spin', 0.1)) this.spin(v);
          break;
        }
        case 'shoot': {
          const v = mine ? 1 : near(e.x, e.z) * 0.5;
          if (v > 0 && this.gate(mine ? 'shootMe' : 'shoot', 0.08)) this.shoot(v);
          break;
        }
        case 'pollen_end':
          if (e.hit) {
            const v = near(e.x, e.z);
            if (v > 0 && this.gate('pollenHit', 0.06)) this.pollenHit(v);
          }
          break;
        case 'hit':
          if (e.targetId === selfId) {
            if (this.gate('hurt', 0.08)) this.hurt();
          } else {
            const v = e.attackerId === selfId ? 1 : near(e.x, e.z) * 0.5;
            if (v > 0 && this.gate('hit', 0.05)) this.hit(v, e.damage >= 20);
          }
          break;
        case 'kill':
          if (e.targetId === selfId) this.defeated();
          else if (e.attackerId === selfId || near(e.x, e.z) > 0.6) this.knockout();
          break;
        case 'pickup':
          if (mine) {
            // 0.6 秒內連續撿，音一個比一個高
            const now = this.ctx.currentTime;
            this.pickStep = now - (this.lastPick ?? 0) < 0.6 ? (this.pickStep ?? 0) + 1 : 0;
            this.lastPick = now;
            if (this.gate('pickup', 0.04)) this.pickup(this.pickStep);
          }
          break;
        case 'quiz_open':
          if (mine) this.quizOpen();
          break;
        case 'quiz_correct':
          if (mine) this.correct();
          break;
        case 'quiz_wrong':
          if (mine) this.wrong();
          break;
        case 'card_gained':
          if (mine) this.card();
          break;
        case 'active':
          if (mine) this.skill();
          break;
        case 'infected':
          if (mine) this.infected();
          break;
        case 'respawn':
          if (mine) this.respawn();
          break;
      }
    }
  }
}

/** 一秒的白雜訊，所有「沙沙」聲共用 */
function makeNoiseBuffer(ctx) {
  const len = ctx.sampleRate;
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  return buf;
}
