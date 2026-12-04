/**
 * 手機觸控操作。
 *
 * 和 keyboard.js 一樣，唯一的工作是把輸入轉成**和電腦玩家相同格式**的指令物件。
 * 模擬核心分不出指令是來自鍵盤、觸控還是電腦。
 *
 * 設計取捨
 * --------
 * 桌機是「WASD 移動 + 滑鼠瞄準」的雙軸操作。手機上做雙搖桿對一般玩家太難，
 * 所以改成**瞄準跟著移動方向**：你往哪走就面向哪。
 * 揮擊有輔助瞄準（扇形裡沒人時自動轉向身邊最近的對手），花粉彈也會自動瞄準，
 * 所以不必另外用一根手指瞄準。
 *
 * 搖桿是「浮動式」的：手指按在左半邊哪裡，搖桿就出現在哪裡。
 * 固定位置的搖桿在不同手掌大小的手機上很難用。
 */

import { emptyCommand } from '../sim/simulation.js';

/** 搖桿的最大位移（像素），超過就維持滿舵 */
const STICK_RADIUS = 52;
/** 小於這個位移視為沒有在移動，避免手指微顫就亂跑 */
const STICK_DEADZONE = 8;

export class TouchController {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {object} dom 觸控介面的 DOM 元素
   */
  constructor(canvas, dom) {
    this.canvas = canvas;
    this.dom = dom;

    /** 正在控制搖桿的那根手指 */
    this.stickTouchId = null;
    this.stickOrigin = { x: 0, y: 0 };
    this.move = { x: 0, y: 0 };

    /** 按住攻擊鍵就連續攻擊 */
    this.attackHeld = false;
    /** 單幀有效，送出後清掉 */
    this.pending = { interact: false, use: null, spin: false };
    /** 按住花粉鍵就連射 */
    this.shootHeld = false;

    this.bindStick();
    this.bindButtons();
  }

  /* ── 搖桿 ── */

  bindStick() {
    const c = this.canvas;

    c.addEventListener('touchstart', (e) => {
      for (const t of e.changedTouches) {
        // 只接受落在左半邊的手指，右半邊留給按鍵
        if (t.clientX > innerWidth * 0.5) continue;
        if (this.stickTouchId !== null) continue;

        this.stickTouchId = t.identifier;
        this.stickOrigin = { x: t.clientX, y: t.clientY };
        this.move = { x: 0, y: 0 };
        this.showStick(t.clientX, t.clientY, 0, 0);
      }
      // 不要讓瀏覽器把它當成捲動或縮放
      if (this.stickTouchId !== null) e.preventDefault();
    }, { passive: false });

    c.addEventListener('touchmove', (e) => {
      for (const t of e.changedTouches) {
        if (t.identifier !== this.stickTouchId) continue;

        let dx = t.clientX - this.stickOrigin.x;
        let dy = t.clientY - this.stickOrigin.y;
        const len = Math.hypot(dx, dy);

        if (len > STICK_RADIUS) {
          dx = (dx / len) * STICK_RADIUS;
          dy = (dy / len) * STICK_RADIUS;
        }

        this.move = len < STICK_DEADZONE ? { x: 0, y: 0 } : { x: dx, y: dy };
        this.showStick(this.stickOrigin.x, this.stickOrigin.y, dx, dy);
        e.preventDefault();
      }
    }, { passive: false });

    const release = (e) => {
      for (const t of e.changedTouches) {
        if (t.identifier !== this.stickTouchId) continue;
        this.stickTouchId = null;
        this.move = { x: 0, y: 0 };
        this.hideStick();
      }
    };
    c.addEventListener('touchend', release, { passive: false });
    c.addEventListener('touchcancel', release, { passive: false });
  }

  showStick(ox, oy, dx, dy) {
    const { stick, knob } = this.dom;
    if (!stick) return;
    stick.style.display = 'block';
    stick.style.left = `${ox}px`;
    stick.style.top = `${oy}px`;
    knob.style.transform = `translate(${dx}px, ${dy}px)`;
  }

  hideStick() {
    if (this.dom.stick) this.dom.stick.style.display = 'none';
  }

  /* ── 按鍵 ── */

  bindButtons() {
    const { attack, interact } = this.dom;

    if (attack) {
      const down = (e) => {
        e.preventDefault();
        this.attackHeld = true;
        attack.classList.add('pressed');
        buzz(10);
      };
      const up = () => {
        this.attackHeld = false;
        attack.classList.remove('pressed');
      };
      attack.addEventListener('touchstart', down, { passive: false });
      attack.addEventListener('touchend', up);
      attack.addEventListener('touchcancel', up);
    }

    // 旋風：點一下放一次；花粉：按住連射
    const { spin, shoot } = this.dom;
    if (spin) {
      spin.addEventListener('touchstart', (e) => {
        e.preventDefault();
        this.pending.spin = true;
        spin.classList.add('pressed');
        buzz(14);
      }, { passive: false });
      const up = () => spin.classList.remove('pressed');
      spin.addEventListener('touchend', up);
      spin.addEventListener('touchcancel', up);
    }
    if (shoot) {
      shoot.addEventListener('touchstart', (e) => {
        e.preventDefault();
        this.shootHeld = true;
        shoot.classList.add('pressed');
        buzz(8);
      }, { passive: false });
      const up = () => {
        this.shootHeld = false;
        shoot.classList.remove('pressed');
      };
      shoot.addEventListener('touchend', up);
      shoot.addEventListener('touchcancel', up);
    }

    if (interact) {
      const down = (e) => {
        e.preventDefault();
        this.pending.interact = true;
        interact.classList.add('pressed');
        buzz(10);
      };
      const up = () => interact.classList.remove('pressed');
      interact.addEventListener('touchstart', down, { passive: false });
      interact.addEventListener('touchend', up);
      interact.addEventListener('touchcancel', up);
    }
  }

  /** HUD 的技能晶片被點到時呼叫 */
  useCard(cardId) {
    this.pending.use = cardId;
  }

  /* ── 產生指令 ── */

  /**
   * @param {object} self 自己的玩家狀態
   * @returns {import('../sim/simulation.js').Command}
   */
  poll(self) {
    const cmd = emptyCommand();

    const len = Math.hypot(this.move.x, this.move.y);
    if (len > 1e-6) {
      // 螢幕的 y 向下，對應世界座標的 +z
      cmd.mx = this.move.x / len;
      cmd.mz = this.move.y / len;
      // 瞄準跟著移動方向
      cmd.ax = cmd.mx;
      cmd.az = cmd.mz;
    } else if (self) {
      // 停住時保持原本的朝向，不要歸零轉向 +z
      cmd.ax = self.ax;
      cmd.az = self.az;
    }

    cmd.attack = this.attackHeld;
    cmd.spin = this.pending.spin;
    cmd.shoot = this.shootHeld;
    cmd.interact = this.pending.interact;
    cmd.use = this.pending.use;

    this.pending.interact = false;
    this.pending.use = null;
    this.pending.spin = false;

    return cmd;
  }
}

/**
 * 觸覺回饋。
 * iOS 的 Safari 不支援 navigator.vibrate，所以 iPhone 上不會震；
 * 按鈕的視覺回饋才是跨平台都有效的那一層。
 */
function buzz(ms) {
  if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
  navigator.vibrate?.(ms);
}

/** 這台裝置是不是以觸控為主 */
export function isTouchDevice() {
  return (
    matchMedia('(pointer: coarse)').matches ||
    ('ontouchstart' in window && navigator.maxTouchPoints > 0)
  );
}
