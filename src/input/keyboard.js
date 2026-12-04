/**
 * 桌機玩家的輸入層：鍵盤與滑鼠。
 *
 * 唯一的工作：把輸入轉成和電腦玩家**完全相同格式**的指令物件。
 * 手機的觸控在 touch.js，兩者擇一使用（main.js 依裝置決定）。
 * 第二版要改成網路玩家時，換掉的也是這一層。
 */

import { emptyCommand } from '../sim/simulation.js';

export class InputController {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {import('../render/scene.js').Scene} scene 用來把滑鼠位置換算成地面座標
   */
  constructor(canvas, scene) {
    this.canvas = canvas;
    this.scene = scene;

    this.keys = new Set();
    this.mouse = { x: 0, z: 1 };
    /** 單幀有效的按鍵，送出後清空 */
    this.pending = { attack: false, interact: false, use: null, spin: false };
    /** 右鍵按住連射花粉彈 */
    this.shootHeld = false;
    /** 攻擊鍵是否按住（按住可連打） */
    this.attackHeld = false;

    addEventListener('keydown', (e) => this.onKeyDown(e));
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => {
      this.keys.clear();
      this.attackHeld = false;
      this.shootHeld = false;
    });

    canvas.addEventListener('mousemove', (e) => this.onMouseMove(e));
    canvas.addEventListener('mousedown', (e) => {
      if (e.button === 0) {
        this.attackHeld = true;
        this.pending.attack = true;
      }
      if (e.button === 2) this.shootHeld = true;
    });
    addEventListener('mouseup', (e) => {
      if (e.button === 0) this.attackHeld = false;
      if (e.button === 2) this.shootHeld = false;
    });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  onKeyDown(e) {
    // 在名字或聊天輸入框打字時，WASD 不該讓角色亂跑
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
    this.keys.add(e.code);
    if (e.code === 'KeyE') this.pending.interact = true;
    if (e.code === 'KeyQ') this.pending.spin = true;
    if (e.code === 'Space') {
      this.pending.attack = true;
      e.preventDefault();
    }
  }

  onMouseMove(e) {
    this.lastMouse = { x: e.clientX, y: e.clientY };
  }

  /**
   * 產生這一幀的指令。
   * @param {object} self 自己的玩家狀態（用來算瞄準方向）
   * @param {Array<{id: string}>} actives 目前擁有的主動技能，依序對應 1/2/3 鍵
   */
  poll(self, actives = []) {
    const cmd = emptyCommand();

    // 移動
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) cmd.mz -= 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) cmd.mz += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) cmd.mx -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) cmd.mx += 1;

    // 瞄準：滑鼠位置換算到地面
    if (this.lastMouse && self) {
      const g = this.scene.screenToGround(this.lastMouse.x, this.lastMouse.y);
      if (g) {
        const dx = g.x - self.x;
        const dz = g.z - self.z;
        const d = Math.hypot(dx, dz);
        if (d > 0.3) {
          cmd.ax = dx / d;
          cmd.az = dz / d;
        }
      }
    } else if (cmd.mx || cmd.mz) {
      // 還沒動過滑鼠時，朝移動方向
      const d = Math.hypot(cmd.mx, cmd.mz);
      cmd.ax = cmd.mx / d;
      cmd.az = cmd.mz / d;
    }

    // 技能：1/2/3 對應目前擁有的主動技能
    for (let i = 0; i < Math.min(3, actives.length); i++) {
      if (this.keys.has(`Digit${i + 1}`)) {
        cmd.use = actives[i].id;
        this.keys.delete(`Digit${i + 1}`);
        break;
      }
    }

    cmd.attack = this.pending.attack || this.attackHeld;
    cmd.spin = this.pending.spin;
    cmd.shoot = this.shootHeld || this.keys.has('KeyF');
    cmd.interact = this.pending.interact;

    this.pending.attack = false;
    this.pending.interact = false;
    this.pending.spin = false;

    return cmd;
  }
}
