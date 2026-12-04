/**
 * 背景音樂：用 Web Audio 即時合成的花園小曲，沒有音檔。
 *
 * 結構：F 大調、I–vi–IV–V（F–Dm–B♭–C）八小節循環。
 *  - 低音：三角波，每拍落在和弦根音
 *  - 琶音：木琴般的短音，八分音符分解和弦
 *  - 主旋律：兩個四小節樂句
 *  - 打擊：輕輕的沙鈴與大鼓
 * 最後 30 秒切到「緊張模式」：速度加快、沙鈴變十六分音符、旋律升高八度。
 *
 * 排程用「提前排一小段」的做法（每 25 毫秒看一次，排未來 0.15 秒內的音），
 * 不受畫面掉幀影響，節奏才穩。
 */

const STORAGE_KEY = 'tulipMusicOn';
const VOLUME = 0.2;

const midi = (n) => 440 * Math.pow(2, (n - 69) / 12);

const CHORDS = [
  { bass: 53, tones: [65, 69, 72, 77] }, // F
  { bass: 50, tones: [62, 65, 69, 74] }, // Dm
  { bass: 46, tones: [58, 62, 65, 70] }, // B♭
  { bass: 48, tones: [60, 64, 67, 72] }, // C
];

// 八小節旋律，每小節八個八分音符；null 是休止
const _ = null;
const MELODY = [
  [72, _, 69, 72, 77, _, 76, 74],
  [74, _, 72, 69, 65, _, _, _],
  [70, _, 69, 70, 74, _, 72, 70],
  [72, _, _, 67, 69, _, 67, _],
  [77, _, 76, 77, 81, _, 79, 77],
  [74, _, 77, 74, 72, _, 69, _],
  [70, 72, 74, _, 77, _, 74, 72],
  [72, _, 76, _, 79, _, _, _],
];
const ARP = [0, 1, 2, 3, 2, 1, 2, 1];

export class Music {
  constructor() {
    this.ctx = null;
    this.out = null;
    this.noise = null;
    this.timer = null;
    this.step = 0; // 十六分音符計數
    this.nextTime = 0;
    this.intense = false;
    this.playing = false;
    let saved = null;
    try {
      saved = localStorage.getItem(STORAGE_KEY);
    } catch {
      /* 私密瀏覽 */
    }
    this.enabled = saved !== '0';
  }

  /** 接上音效模組已經喚醒的音訊環境 */
  attach(ctx, noise) {
    if (this.ctx || !ctx) return;
    this.ctx = ctx;
    this.noise = noise;
    this.out = ctx.createGain();
    this.out.gain.value = 0;
    // 柔一點：切掉刺耳的高頻
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 5200;
    this.out.connect(lp).connect(ctx.destination);
  }

  setEnabled(on) {
    this.enabled = on;
    try {
      localStorage.setItem(STORAGE_KEY, on ? '1' : '0');
    } catch {
      /* 私密瀏覽 */
    }
  }

  /**
   * 每幀呼叫：要不要播、要不要緊張。
   * @param {boolean} want 遊戲進行中、沒暫停、音效與音樂都開著
   * @param {boolean} intense 最後 30 秒
   */
  update(want, intense) {
    if (!this.ctx) return;
    this.intense = intense;
    if (want && !this.playing) this.start();
    else if (!want && this.playing) this.stop();
  }

  start() {
    this.playing = true;
    const t = this.ctx.currentTime;
    this.out.gain.cancelScheduledValues(t);
    this.out.gain.setTargetAtTime(VOLUME, t, 0.4);
    this.nextTime = t + 0.05;
    if (!this.timer) this.timer = setInterval(() => this.schedule(), 25);
  }

  stop() {
    this.playing = false;
    const t = this.ctx.currentTime;
    this.out.gain.cancelScheduledValues(t);
    this.out.gain.setTargetAtTime(0, t, 0.25);
    // 淡出之後才停止排程，省電
    setTimeout(() => {
      if (!this.playing && this.timer) {
        clearInterval(this.timer);
        this.timer = null;
      }
    }, 1200);
  }

  schedule() {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const ahead = this.ctx.currentTime + 0.15;
    // 掉太遠（分頁在背景很久）就重新對齊，不要一口氣補一堆音
    if (this.nextTime < this.ctx.currentTime - 0.2) this.nextTime = this.ctx.currentTime + 0.05;
    while (this.nextTime < ahead) {
      this.playStep(this.step, this.nextTime);
      const bpm = this.intense ? 128 : 104;
      this.nextTime += 60 / bpm / 4;
      this.step = (this.step + 1) % (16 * 8);
    }
  }

  playStep(step, t) {
    const bar = Math.floor(step / 16);
    const s16 = step % 16;
    const chord = CHORDS[bar % 4];
    const beat = 60 / (this.intense ? 128 : 104);

    // 大鼓：一、三拍（緊張時每拍）
    if (s16 === 0 || s16 === 8 || (this.intense && s16 % 4 === 0)) this.kick(t);
    // 沙鈴：反拍八分（緊張時十六分）
    if (this.intense ? s16 % 2 === 1 : s16 % 4 === 2) this.shaker(t, s16 % 4 === 2 ? 0.07 : 0.04);

    // 低音：每拍根音，第四拍跳八度
    if (s16 % 4 === 0) {
      const n = s16 === 12 ? chord.bass + 12 : chord.bass;
      this.voice(midi(n), t, beat * 0.8, 'triangle', 0.32);
    }

    if (s16 % 2 === 0) {
      const e8 = s16 / 2;
      // 琶音
      const a = chord.tones[ARP[e8]];
      this.pluck(midi(a + 12), t, 0.09);
      // 旋律
      const m = MELODY[bar][e8];
      if (m !== null) this.lead(midi(m + (this.intense ? 12 : 0)), t, beat * 0.9);
    }
  }

  /* ── 音色 ── */

  voice(f, t, dur, type, vol) {
    const c = this.ctx;
    const o = c.createOscillator();
    o.type = type;
    o.frequency.value = f;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.out);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  /** 木琴：正弦波加一點高八度泛音，很快衰減 */
  pluck(f, t, vol) {
    this.voice(f, t, 0.22, 'sine', vol);
    this.voice(f * 4, t, 0.05, 'sine', vol * 0.25);
  }

  /** 主旋律：三角波，帶一點顫音 */
  lead(f, t, dur) {
    const c = this.ctx;
    const o = c.createOscillator();
    o.type = 'triangle';
    o.frequency.value = f;
    const lfo = c.createOscillator();
    lfo.frequency.value = 5.5;
    const depth = c.createGain();
    depth.gain.value = f * 0.006;
    lfo.connect(depth).connect(o.frequency);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.16, t + 0.02);
    g.gain.setTargetAtTime(0.08, t + 0.05, 0.08);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.out);
    o.start(t);
    lfo.start(t);
    o.stop(t + dur + 0.02);
    lfo.stop(t + dur + 0.02);
  }

  kick(t) {
    const c = this.ctx;
    const o = c.createOscillator();
    o.frequency.setValueAtTime(130, t);
    o.frequency.exponentialRampToValueAtTime(45, t + 0.12);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.35, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
    o.connect(g).connect(this.out);
    o.start(t);
    o.stop(t + 0.18);
  }

  shaker(t, vol) {
    if (!this.noise) return;
    const c = this.ctx;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    const f = c.createBiquadFilter();
    f.type = 'highpass';
    f.frequency.value = 6000;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
    src.connect(f).connect(g).connect(this.out);
    src.start(t, Math.random() * 0.5);
    src.stop(t + 0.06);
  }
}
