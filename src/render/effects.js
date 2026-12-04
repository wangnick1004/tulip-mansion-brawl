/**
 * 視覺回饋：攻擊範圍指示與各種短暫特效。
 *
 * 全部只讀模擬狀態與它產生的事件，不影響遊戲邏輯。
 * 相同種子的對局，開不開特效結果都一樣。
 *
 * 為什麼需要這些
 * --------------
 * 第一次實機試玩的回饋是「不知道怎麼攻擊，也不知道往哪裡攻擊」。
 * 原因是攻擊判定是一個看不見的扇形：玩家沒有任何線索知道範圍多大、面向哪邊，
 * 打中了也沒有任何畫面變化。所以這裡做兩件事：
 *
 *   1. 腳下常駐一個扇形，直接把「會打到哪裡」畫出來，有敵人進範圍就變色。
 *   2. 攻擊、命中、擊倒各自有特效，讓每一次操作都有結果。
 */

import * as THREE from 'three';
import { PLAYER, TICK_RATE } from '../sim/constants.js';
import { attackReach, assistedAim, attackWouldHit, currentRadius } from '../sim/simulation.js';

/** 攻擊扇形的半角（弧度），由判定用的 cos 閾值反推 */
const HALF_ARC = Math.acos(PLAYER.attackArcCos);

/*
 * 特效的形狀全部共用、只建立一次。
 *
 * 八個玩家每 0.45 秒就可能揮一次，每次都 new 一個幾何體，等於每秒上傳十幾個
 * 新的頂點緩衝到 GPU 再丟掉。在手機上這種小額配置累積起來會造成卡頓，
 * 所以形狀共用，每個特效只帶自己的材質（顏色與透明度各自不同）。
 */
let SWING_GEO = null;
let RING_GEO = null;
function swingGeometry() {
  if (!SWING_GEO) {
    SWING_GEO = new THREE.RingGeometry(0.3, 1, 24, 1, -HALF_ARC, HALF_ARC * 2);
    SWING_GEO.rotateX(-Math.PI / 2);
  }
  return SWING_GEO;
}
function ringGeometry() {
  if (!RING_GEO) {
    RING_GEO = new THREE.RingGeometry(0.72, 1, 24);
    RING_GEO.rotateX(-Math.PI / 2);
  }
  return RING_GEO;
}

const COLOR = {
  idle: 0x6f93c0,     // 範圍內沒有敵人
  ready: 0xe8457a,    // 有敵人可以打
  swing: 0xffffff,
  hit: 0xff9a5c,
  kill: 0xe8b84b,
  pickup: 0xd8c48a,
  spin: 0xf07ab4,     // 花瓣旋風
  pollen: 0xffd23f,   // 花粉彈
};

export class Effects {
  /**
   * @param {THREE.Scene} scene
   */
  constructor(scene) {
    this.scene = scene;
    /** 進行中的短暫特效 */
    this.active = [];
    /** 鏡頭震動的剩餘強度 */
    this.shake = 0;

    this.buildAimIndicator();
    this.buildPollen();
  }

  /* ── 花粉彈 ── */

  buildPollen() {
    // 一顆發光的小球，用 InstancedMesh 一次畫完所有花粉彈
    const geo = new THREE.SphereGeometry(0.28, 10, 8);
    const mat = new THREE.MeshBasicMaterial({ color: COLOR.pollen });
    this.pollen = new THREE.InstancedMesh(geo, mat, 64);
    this.pollen.count = 0;
    this.pollen.frustumCulled = false;
    this.scene.add(this.pollen);
    this._m = new THREE.Matrix4();
  }

  /** 每幀把飛行中的花粉彈畫出來 */
  syncProjectiles(state) {
    const list = state.projectiles ?? [];
    const n = Math.min(list.length, 64);
    for (let i = 0; i < n; i++) {
      const b = list[i];
      this._m.makeTranslation(b.x, 1.0, b.z);
      this.pollen.setMatrixAt(i, this._m);
    }
    this.pollen.count = n;
    this.pollen.instanceMatrix.needsUpdate = true;
  }

  /* ── 攻擊範圍指示 ── */

  buildAimIndicator() {
    // 扇形以 +X 為中心展開，之後用 rotation.y 轉到面向的方向
    const geo = new THREE.RingGeometry(0.45, 1, 28, 1, -HALF_ARC, HALF_ARC * 2);
    geo.rotateX(-Math.PI / 2);

    this.aimMat = new THREE.MeshBasicMaterial({
      color: COLOR.idle,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    this.aim = new THREE.Mesh(geo, this.aimMat);
    this.aim.renderOrder = 2;
    this.aim.visible = false;
    this.scene.add(this.aim);

    // 外緣的細線，讓範圍的邊界更清楚
    const edge = new THREE.RingGeometry(0.93, 1, 28, 1, -HALF_ARC, HALF_ARC * 2);
    edge.rotateX(-Math.PI / 2);
    this.aimEdgeMat = new THREE.MeshBasicMaterial({
      color: COLOR.idle,
      transparent: true,
      opacity: 0.75,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    // 自己腳下的白色圓圈：明亮的花園裡有八朵花，一眼找到自己
    const selfRing = new THREE.RingGeometry(0.85, 1, 40);
    selfRing.rotateX(-Math.PI / 2);
    this.selfRing = new THREE.Mesh(
      selfRing,
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthWrite: false }),
    );
    this.selfRing.renderOrder = 2;
    this.selfRing.visible = false;
    this.scene.add(this.selfRing);

    this.aimEdge = new THREE.Mesh(edge, this.aimEdgeMat);
    this.aimEdge.renderOrder = 3;
    this.aimEdge.visible = false;
    this.scene.add(this.aimEdge);
  }

  /**
   * 每幀更新扇形：位置、朝向、半徑，以及範圍內有沒有敵人。
   * @param {object} state
   * @param {object} self 自己的玩家狀態
   */
  updateAim(state, self) {
    const show = !!self && self.alive && !self.quiz && state.status === 'running';
    this.aim.visible = show;
    this.aimEdge.visible = show;
    this.selfRing.visible = !!self && self.alive;
    if (this.selfRing.visible) {
      const rr = currentRadius(self) + 0.25;
      this.selfRing.position.set(self.x, 0.05, self.z);
      this.selfRing.scale.set(rr, 1, rr);
    }
    if (!show) return;

    // 扇形畫到「自己身體邊緣往外能打多遠」：對手的身體一碰到扇形就打得到。
    // 半徑與判定都來自 simulation.js，不在這裡另算。
    const range = attackReach(self);

    // 輔助瞄準會轉向的話，扇形直接畫在「按下去會打的方向」
    const aim = assistedAim(state, self) ?? { ax: self.ax, az: self.az };
    for (const mesh of [this.aim, this.aimEdge]) {
      mesh.position.set(self.x, 0.06, self.z);
      // 扇形的本地 +X 要轉到面向的方向 (ax, az)
      mesh.rotation.y = Math.atan2(-aim.az, aim.ax);
      mesh.scale.set(range, 1, range);
    }

    // 冷卻中就淡一點，玩家看得出還不能打
    const cooling = state.tick < self.attackReadyAt;
    const inRange = hasTargetInArc(state, self);
    const color = inRange ? COLOR.ready : COLOR.idle;

    this.aimMat.color.setHex(color);
    this.aimEdgeMat.color.setHex(color);
    this.aimMat.opacity = cooling ? 0.1 : inRange ? 0.3 : 0.2;
    this.aimEdgeMat.opacity = cooling ? 0.3 : inRange ? 0.95 : 0.6;
  }

  /* ── 短暫特效 ── */

  /**
   * 依模擬產生的事件生成特效。
   * @param {object} state
   * @param {string} selfId
   */
  handleEvents(state, selfId) {
    for (const e of state.events) {
      switch (e.type) {
        case 'attack':
          this.swing(state, e);
          break;
        case 'hit':
          this.hit(e);
          if (e.attackerId === selfId) this.shake = Math.max(this.shake, 0.18);
          if (e.targetId === selfId) this.shake = Math.max(this.shake, 0.3);
          break;
        case 'kill':
          this.burst(e.x, e.z);
          break;
        case 'pickup':
          // 撿球根不特別做特效，畫面上球根消失本身就是回饋
          break;
        case 'active':
          this.pulse(e.x, e.z, 2.6, COLOR.ready);
          break;
        case 'spin':
          // 旋風：兩圈粉紅色往外擴散，大小就是實際打得到的範圍
          this.pulse(e.x, e.z, e.reach + 0.6, COLOR.spin, 0.38);
          this.pulse(e.x, e.z, (e.reach + 0.6) * 0.7, COLOR.spin, 0.26);
          if (e.playerId === selfId && e.hits > 0) this.shake = Math.max(this.shake, 0.25);
          break;
        case 'pollen_end':
          this.pulse(e.x, e.z, e.hit ? 1.3 : 0.7, COLOR.pollen, 0.22);
          break;
      }
    }
  }

  /** 揮擊：扇形往外擴散後淡出 */
  swing(state, e) {
    const p = state.players.find((x) => x.id === e.playerId);
    if (!p) return;
    const range = attackReach(p);

    const geo = swingGeometry();
    const mat = new THREE.MeshBasicMaterial({
      color: e.hit ? COLOR.hit : COLOR.swing,
      transparent: true,
      opacity: 0.8,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(p.x, 0.12, p.z);
    mesh.rotation.y = Math.atan2(-p.az, p.ax);
    mesh.renderOrder = 4;
    this.scene.add(mesh);

    this.active.push({
      mesh,
      mat,
      life: 0,
      ttl: 0.22,
      from: range * 0.55,
      to: range * 1.1,
    });
  }

  /** 命中：在目標位置炸一圈 */
  hit(e) {
    this.pulse(e.x, e.z, 1.6, COLOR.hit, 0.28);
  }

  /** 擊倒：比較大的一圈 */
  burst(x, z) {
    this.pulse(x, z, 3.4, COLOR.kill, 0.5);
  }

  /** 通用的擴散圓環 */
  pulse(x, z, size, color, ttl = 0.35) {
    const geo = ringGeometry();
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, 0.14, z);
    mesh.renderOrder = 4;
    this.scene.add(mesh);

    this.active.push({ mesh, mat, life: 0, ttl, from: 0.3, to: size });
  }

  /**
   * 推進所有特效，回傳這一幀的鏡頭震動位移。
   * @param {number} dt 秒
   */
  update(dt) {
    for (let i = this.active.length - 1; i >= 0; i--) {
      const fx = this.active[i];
      fx.life += dt;
      const t = fx.life / fx.ttl;

      if (t >= 1) {
        this.scene.remove(fx.mesh);
        fx.mat.dispose();
        this.active.splice(i, 1);
        continue;
      }

      // 先快後慢的擴散，淡出用平方讓尾巴更乾淨
      const ease = 1 - (1 - t) * (1 - t);
      const scale = fx.from + (fx.to - fx.from) * ease;
      fx.mesh.scale.set(scale, 1, scale);
      fx.mat.opacity = 0.85 * (1 - t) * (1 - t);
    }

    if (this.shake > 0) {
      this.shake = Math.max(0, this.shake - dt * 2.2);
    }

    const s = this.shake;
    return s > 0
      ? { x: (Math.random() - 0.5) * s, z: (Math.random() - 0.5) * s }
      : { x: 0, z: 0 };
  }

  /** 換一局時清掉殘留的特效 */
  reset() {
    for (const fx of this.active) {
      this.scene.remove(fx.mesh);
      fx.mat.dispose();
    }
    this.active.length = 0;
    this.shake = 0;
    this.pollen.count = 0;
  }
}

/**
 * 扇形範圍內有沒有可以打的對手。判定和 simulation.js 的攻擊一致。
 *
 * HUD 也用這個：攻擊鍵在真的打得到人的時候才亮起來，
 * 這是「不知道怎麼攻擊」最直接的解法。
 */
/** 現在按攻擊，有沒有人會被打到（與模擬核心的判定完全相同） */
export function hasTargetInArc(state, self) {
  return attackWouldHit(state, self);
}

export { TICK_RATE, HALF_ARC };
