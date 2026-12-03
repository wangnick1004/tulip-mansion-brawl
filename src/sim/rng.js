/**
 * 固定種子的亂數產生器（mulberry32）。
 *
 * 可重現性是研究面的硬需求：相同種子 + 相同指令序列，必須得到完全相同的結果。
 * 因此模擬核心內**不得**使用 Math.random()，一切隨機都要經過這裡。
 */
export class Rng {
  /** @param {number} seed 32 位元整數種子 */
  constructor(seed = 1) {
    this.seed = seed >>> 0;
    this.state = this.seed;
  }

  /** 下一個 [0, 1) 的浮點數 */
  next() {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** [min, max) 的浮點數 */
  range(min, max) {
    return min + this.next() * (max - min);
  }

  /** [min, max] 的整數 */
  int(min, max) {
    return Math.floor(this.range(min, max + 1));
  }

  /** 從陣列中取一個元素 */
  pick(arr) {
    return arr[this.int(0, arr.length - 1)];
  }

  /**
   * Fisher–Yates 洗牌，回傳新陣列（不改動原陣列）。
   * 用於題目順序與選項順序。
   */
  shuffle(arr) {
    const out = arr.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = this.int(0, i);
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }

  /** 以機率 p 回傳 true */
  chance(p) {
    return this.next() < p;
  }

  /** 匯出目前狀態，供存檔與重現 */
  snapshot() {
    return { seed: this.seed, state: this.state };
  }

  /** 還原狀態 */
  restore(snap) {
    this.seed = snap.seed >>> 0;
    this.state = snap.state >>> 0;
  }
}
