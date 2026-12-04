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
import { ParticlePool, petalGeometry, sparkGeometry } from './particles.js';

/** 八種花色（scene.js 也用這一份），擊倒時花瓣用被擊倒者的顏色 */
export const TULIP_HEX = {
  red: 0xd1434a,
  white: 0xf0ece4,
  yellow: 0xe8c54b,
  purple: 0x8d6bc4,
  pink: 0xe08ab0,
  orange: 0xe08a46,
  crimson: 0xa32b3c,
  magenta: 0xc4559e,
};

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

let SLASH_GEO = null;
/** 揮擊的刀光：一道細細的弧（約 100 度），放在腰部高度 */
function slashGeometry() {
  if (!SLASH_GEO) {
    SLASH_GEO = new THREE.RingGeometry(0.82, 1, 32, 1, -0.9, 1.8);
    SLASH_GEO.rotateX(-Math.PI / 2);
  }
  return SLASH_GEO;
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
  /*
   * 明亮的地板上，淡色或白色的特效會被吃掉（第一次換亮色配色後的回饋：「畫面沒有很清楚」）。
   * 所以特效一律用飽和的顏色，並且疊在角色腰部的高度，不只畫在地上。
   */
  slash: 0xff2d7a,    // 揮擊的刀光
  slashHit: 0xff7a1a, // 揮擊打中
  spark: 0xffb000,    // 命中火花
  sparkHot: 0xff4d00,
};

export class Effects {
  /**
   * @param {THREE.Scene} scene
   */
  constructor(scene, camera, canvas) {
    this.scene = scene;
    this.camera = camera;
    this.canvas = canvas;
    this.lastDt = 1 / 60;
    /** 花瓣（旋風、揮擊、擊倒）與火花（命中、花粉） */
    this.petals = new ParticlePool(scene, petalGeometry(), { max: 400, scale: 1.8 });
    this.sparks = new ParticlePool(scene, sparkGeometry(), { max: 320, faceCamera: true, scale: 1.6 });
    this.buildDamageNumbers();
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
    const geo = new THREE.IcosahedronGeometry(0.4, 1);
    // 深一點的橘黃：在米色地板上才看得清楚
    const mat = new THREE.MeshBasicMaterial({ color: 0xff9a00 });
    this.pollen = new THREE.InstancedMesh(geo, mat, 64);
    this.pollen.count = 0;
    this.pollen.frustumCulled = false;
    this.scene.add(this.pollen);
    // 外圈光暈：半透明的大一號球，讓花粉彈在亮地板上也很顯眼
    this.pollenHalo = new THREE.InstancedMesh(
      new THREE.IcosahedronGeometry(0.8, 1),
      new THREE.MeshBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 0.5, depthWrite: false }),
      64,
    );
    this.pollenHalo.count = 0;
    this.pollenHalo.frustumCulled = false;
    this.scene.add(this.pollenHalo);
    // 地上的小影子：看得出花粉彈飛在哪條路線上
    const shadowGeo = new THREE.CircleGeometry(0.45, 16).rotateX(-Math.PI / 2);
    this.pollenShadow = new THREE.InstancedMesh(
      shadowGeo,
      new THREE.MeshBasicMaterial({ color: 0x7a4a00, transparent: true, opacity: 0.3, depthWrite: false }),
      64,
    );
    this.pollenShadow.count = 0;
    this.pollenShadow.frustumCulled = false;
    this.scene.add(this.pollenShadow);
    this._m = new THREE.Matrix4();
  }

  /** 每幀把飛行中的花粉彈畫出來 */
  syncProjectiles(state) {
    const list = state.projectiles ?? [];
    const n = Math.min(list.length, 64);
    const pulse = 1 + Math.sin(performance.now() / 60) * 0.12;
    for (let i = 0; i < n; i++) {
      const b = list[i];
      this._m.makeTranslation(b.x, 1.0, b.z);
      this.pollen.setMatrixAt(i, this._m);
      this._m.makeScale(pulse, pulse, pulse).setPosition(b.x, 1.0, b.z);
      this.pollenHalo.setMatrixAt(i, this._m);
      this._m.makeTranslation(b.x, 0.04, b.z);
      this.pollenShadow.setMatrixAt(i, this._m);
      // 拖尾：每幀在後面留下一兩顆很快消失的花粉
      if (Math.random() < 0.9) {
        this.sparks.emit({
          x: b.x + (Math.random() - 0.5) * 0.2,
          y: 1.0 + (Math.random() - 0.5) * 0.2,
          z: b.z + (Math.random() - 0.5) * 0.2,
          vx: -b.vx * 0.05,
          vz: -b.vz * 0.05,
          color: Math.random() < 0.5 ? 0xff9a00 : 0xffd23f,
          size: 0.42,
          ttl: 0.32,
        });
      }
    }
    this.pollen.count = n;
    this.pollenHalo.count = n;
    this.pollenShadow.count = n;
    this.pollen.instanceMatrix.needsUpdate = true;
    this.pollenHalo.instanceMatrix.needsUpdate = true;
    this.pollenShadow.instanceMatrix.needsUpdate = true;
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
    const self = state.players.find((p) => p.id === selfId);
    if (self) {
      this.selfX = self.x;
      this.selfZ = self.z;
    }
    for (const e of state.events) {
      this.trackStreaks(e, selfId);
      switch (e.type) {
        case 'attack':
          this.swing(state, e);
          break;
        case 'hit':
          this.hit(e, selfId);
          if (e.attackerId === selfId) this.shake = Math.max(this.shake, 0.18);
          if (e.targetId === selfId) this.shake = Math.max(this.shake, 0.3);
          break;
        case 'kill':
          this.knockout(state, e, selfId);
          break;
        case 'pickup':
          if (e.playerId === selfId) this.pickupSparkle(state, e.playerId);
          break;
        case 'active':
          this.pulse(e.x, e.z, 2.6, COLOR.ready);
          this.ring(e.x, e.z, 1.0, 2.2, 0xffd23f, 0.4);
          break;
        case 'spin':
          this.tornado(state, e, selfId);
          break;
        case 'shoot':
          this.muzzle(state, e);
          break;
        case 'pollen_end':
          this.pollenBurst(e);
          break;
        case 'infected':
          this.infectedBurst(state, e, selfId);
          break;
        case 'bounty':
          // 擊倒第一名：搶到的球根
          this.damageNumber(e.x, e.z, `👑 +${e.amount}`, e.attackerId === selfId ? 'streak' : 'other');
          break;
        case 'wilt': {
          // 凋謝：一兩片花瓣飄落
          const p = state.players.find((x) => x.id === e.playerId);
          const color = TULIP_HEX[p?.color] ?? 0xd1434a;
          for (let i = 0; i < 3; i++) {
            this.petals.emit({
              x: e.x + (Math.random() - 0.5), y: 1.8, z: e.z + (Math.random() - 0.5),
              vx: (Math.random() - 0.5) * 1.5, vy: 0.5, vz: (Math.random() - 0.5) * 1.5,
              color, size: 0.35, ttl: 1.2, gravity: 2, drag: 1,
            });
          }
          break;
        }
      }
    }
  }

  /** 被蚜蟲感染：綠色病毒顆粒爆開，頭上跳字 */
  infectedBurst(state, e, selfId) {
    const p = state.players.find((x) => x.id === e.playerId);
    if (!p) return;
    for (let i = 0; i < 18; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 1.5 + Math.random() * 2.5;
      this.sparks.emit({
        x: p.x, y: 1.5, z: p.z, vx: Math.cos(a) * sp, vy: 1 + Math.random() * 2.5, vz: Math.sin(a) * sp,
        color: i % 3 ? 0x6cc04a : 0xd9f28a, size: 0.4, ttl: 0.6, gravity: 3, drag: 2,
      });
    }
    this.pulse(p.x, p.z, 1.8, 0x6cc04a, 0.4);
    // 白、黃品種不顯症狀，但還是要讓玩家知道自己帶原了
    const text = e.symptomatic ? '感染！' : '隱性帶原';
    if (p.id === selfId || Math.hypot(p.x - (this.selfX ?? p.x), p.z - (this.selfZ ?? p.z)) < 12) {
      this.damageNumber(p.x, p.z, text, 'sick');
    }
  }

  /**
   * 連擊與連殺：只算自己的。1.6 秒內連續命中三次以上跳「連擊 ×N」，
   * 6 秒內連續擊倒跳「雙殺」「三殺」。
   */
  trackStreaks(e, selfId) {
    const now = performance.now() / 1000;
    if (e.type === 'hit' && e.attackerId === selfId) {
      this.combo = now < (this.comboUntil ?? 0) ? (this.combo ?? 0) + 1 : 1;
      this.comboUntil = now + 1.6;
      if (this.combo >= 3) this.damageNumber(e.x, e.z, `連擊 ×${this.combo}`, 'combo');
    }
    if (e.type === 'kill' && e.attackerId === selfId) {
      this.multi = now < (this.multiUntil ?? 0) ? (this.multi ?? 0) + 1 : 1;
      this.multiUntil = now + 6;
      const names = { 2: '雙殺！', 3: '三殺！' };
      if (this.multi >= 2) this.damageNumber(e.x, e.z, names[this.multi] ?? '無人能擋！', 'streak');
    }
    if (e.type === 'kill' && e.targetId === selfId) {
      this.combo = 0;
      this.multi = 0;
    }
  }

  /**
   * 揮擊：地上一片扇形 + 腰部高度一道橫掃的刀光（左右輪流）+ 沿著刀光飛出的花瓣。
   */
  swing(state, e) {
    const p = state.players.find((x) => x.id === e.playerId);
    if (!p) return;
    const range = attackReach(p);
    const yaw = Math.atan2(-p.az, p.ax);
    this.swingSide = (this.swingSide ?? 1) * -1;
    const dir = this.swingSide;
    const color = e.hit ? COLOR.slashHit : COLOR.slash;

    // 地上的扇形
    const ground = this.addMesh(swingGeometry(), color, 0.55, p.x, 0.12, p.z, yaw);
    this.active.push({ mesh: ground, mat: ground.material, life: 0, ttl: 0.24, from: range * 0.6, to: range * 1.05, peak: 0.55 });

    // 刀光：腰部高度的細弧，從一側掃到另一側
    const slash = this.addMesh(slashGeometry(), color, 0.95, p.x, 1.0, p.z, yaw - dir * 0.7);
    this.active.push({
      mesh: slash, mat: slash.material, life: 0, ttl: 0.22,
      from: range * 0.95, to: range * 1.1, peak: 0.95,
      rot0: yaw - dir * 0.7, rot1: yaw + dir * 0.7,
    });

    // 花瓣沿著刀光飛出去
    for (let i = 0; i < 9; i++) {
      const a = Math.atan2(p.az, p.ax) + (Math.random() - 0.5) * HALF_ARC * 2;
      const r = range * (0.6 + Math.random() * 0.4);
      this.petals.emit({
        x: p.x + Math.cos(a) * r, y: 0.9 + Math.random() * 0.4, z: p.z + Math.sin(a) * r,
        vx: Math.cos(a) * 3 + -Math.sin(a) * dir * 3, vy: 1.5 + Math.random() * 1.5,
        vz: Math.sin(a) * 3 + Math.cos(a) * dir * 3,
        color: i % 3 === 0 ? 0xffffff : color, size: 0.32, ttl: 0.5, gravity: 6, drag: 3,
      });
    }
  }

  /** 命中：火花四射 + 一圈衝擊 + 傷害數字 */
  hit(e, selfId) {
    this.pulse(e.x, e.z, 1.8, COLOR.hit, 0.28);
    const n = e.damage >= 20 ? 14 : 9;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 4 + Math.random() * 5;
      this.sparks.emit({
        x: e.x, y: 1.0 + Math.random() * 0.5, z: e.z,
        vx: Math.cos(a) * sp, vy: 2 + Math.random() * 4, vz: Math.sin(a) * sp,
        color: Math.random() < 0.5 ? COLOR.spark : COLOR.sparkHot,
        size: 0.42, ttl: 0.35, gravity: 14, drag: 4,
      });
    }
    const kind = e.targetId === selfId ? 'hurt' : e.attackerId === selfId ? 'deal' : 'other';
    this.damageNumber(e.x, e.z, `${e.damage}`, kind);
  }

  /** 擊倒：被擊倒者顏色的花瓣大爆炸 + 金色火花 + 大圈 */
  knockout(state, e, selfId) {
    this.burst(e.x, e.z);
    const t = state.players.find((p) => p.id === e.targetId);
    const color = TULIP_HEX[t?.color] ?? 0xd1434a;
    for (let i = 0; i < 34; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 2 + Math.random() * 5;
      this.petals.emit({
        x: e.x, y: 1.4, z: e.z,
        vx: Math.cos(a) * sp, vy: 3 + Math.random() * 5, vz: Math.sin(a) * sp,
        color: i % 4 === 0 ? 0xffffff : color, size: 0.45, ttl: 1.1, gravity: 7, drag: 1.5,
      });
    }
    for (let i = 0; i < 12; i++) {
      const a = Math.random() * Math.PI * 2;
      this.sparks.emit({
        x: e.x, y: 1.2, z: e.z, vx: Math.cos(a) * 6, vy: 4, vz: Math.sin(a) * 6,
        color: 0xffd23f, size: 0.5, ttl: 0.5, gravity: 10, drag: 3,
      });
    }
    if (e.attackerId === selfId) this.damageNumber(e.x, e.z, '擊倒！', 'ko');
  }

  /** 花瓣旋風：一圈花瓣繞著角色往上捲 + 地上與空中兩道衝擊環 */
  tornado(state, e, selfId) {
    const reach = e.reach + 0.6;
    this.ring(e.x, e.z, 0.4, reach, COLOR.spin, 0.4, 0.15);
    this.ring(e.x, e.z, 0.4, reach * 0.8, 0xff2d7a, 0.3, 1.2);
    for (let i = 0; i < 32; i++) {
      const a = (i / 32) * Math.PI * 2;
      const r = 0.6 + Math.random() * 0.8;
      const tang = 7 + Math.random() * 3;
      this.petals.emit({
        x: e.x + Math.cos(a) * r, y: 0.3 + Math.random() * 1.2, z: e.z + Math.sin(a) * r,
        // 切線方向（繞圈）加上往外、往上
        vx: -Math.sin(a) * tang + Math.cos(a) * reach * 1.4,
        vy: 3 + Math.random() * 3,
        vz: Math.cos(a) * tang + Math.sin(a) * reach * 1.4,
        color: i % 3 === 0 ? 0xffffff : i % 3 === 1 ? COLOR.spin : 0xff2d7a,
        size: 0.42, ttl: 0.75, gravity: 5, drag: 2.2,
      });
    }
    if (e.playerId === selfId && e.hits > 0) this.shake = Math.max(this.shake, 0.25);
  }

  /** 射出花粉：嘴前一團黃色 */
  muzzle(state, e) {
    const p = state.players.find((x) => x.id === e.playerId);
    if (!p) return;
    const r = currentRadius(p) + 0.3;
    const mx = p.x + p.ax * r;
    const mz = p.z + p.az * r;
    for (let i = 0; i < 8; i++) {
      const spread = (Math.random() - 0.5) * 1.2;
      this.sparks.emit({
        x: mx, y: 1.0, z: mz,
        vx: (p.ax + -p.az * spread) * 4, vy: Math.random() * 2, vz: (p.az + p.ax * spread) * 4,
        color: i % 2 ? 0xffc400 : 0xfff1a8, size: 0.38, ttl: 0.3, drag: 6,
      });
    }
  }

  /** 花粉彈命中或撞牆：黃色爆開 */
  pollenBurst(e) {
    const n = e.hit ? 16 : 8;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = e.hit ? 3 + Math.random() * 4 : 1.5 + Math.random() * 2;
      this.sparks.emit({
        x: e.x, y: 1.0, z: e.z, vx: Math.cos(a) * sp, vy: 1 + Math.random() * 3, vz: Math.sin(a) * sp,
        color: i % 2 ? 0xff9a00 : 0xffd23f, size: 0.44, ttl: 0.45, gravity: 6, drag: 3,
      });
    }
    this.pulse(e.x, e.z, e.hit ? 1.4 : 0.8, COLOR.pollen, 0.22);
  }

  /** 撿到球根：幾顆金色小星星往上飄 */
  pickupSparkle(state, playerId) {
    const p = state.players.find((x) => x.id === playerId);
    if (!p) return;
    for (let i = 0; i < 4; i++) {
      this.sparks.emit({
        x: p.x + (Math.random() - 0.5) * 0.6, y: 0.5, z: p.z + (Math.random() - 0.5) * 0.6,
        vy: 2 + Math.random() * 1.5, color: 0xffd23f, size: 0.26, ttl: 0.5, drag: 1,
      });
    }
  }

  /** 建一片特效網格（共用幾何，材質各自一份才能各自淡出） */
  addMesh(geo, color, opacity, x, y, z, rotY) {
    const mat = new THREE.MeshBasicMaterial({
      color, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    mesh.rotation.y = rotY;
    mesh.renderOrder = 5;
    this.scene.add(mesh);
    return mesh;
  }

  /** 擴散的環，可以指定高度（旋風用兩層） */
  ring(x, z, from, to, color, ttl, y = 0.14) {
    const mesh = this.addMesh(ringGeometry(), color, 0.95, x, y, z, 0);
    this.active.push({ mesh, mat: mesh.material, life: 0, ttl, from, to, peak: 0.95 });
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

  /* ── 傷害數字 ── */

  /**
   * 傷害數字用 DOM 疊在畫面上（字在任何背景上都清楚，也不用做字型貼圖）。
   * 固定 24 個元素輪流使用，不在遊戲中途新增 DOM。
   */
  buildDamageNumbers() {
    const layer = document.createElement('div');
    layer.id = 'dmg-layer';
    document.body.appendChild(layer);
    this.numbers = [];
    for (let i = 0; i < 24; i++) {
      const el = document.createElement('div');
      el.className = 'dmg';
      el.style.display = 'none';
      layer.appendChild(el);
      this.numbers.push({ el, x: 0, z: 0, life: 0, ttl: 0, dx: 0 });
    }
    this.numberCursor = 0;
    this._v = new THREE.Vector3();
  }

  /** @param {'deal'|'hurt'|'other'|'ko'|'sick'|'combo'|'streak'} kind */
  damageNumber(x, z, text, kind) {
    const d = this.numbers[this.numberCursor];
    this.numberCursor = (this.numberCursor + 1) % this.numbers.length;
    d.x = x;
    d.z = z;
    d.life = 0;
    d.ttl = kind === 'ko' || kind === 'streak' || kind === 'sick' ? 1.2 : kind === 'combo' ? 0.9 : 0.75;
    d.dx = (Math.random() - 0.5) * 0.8;
    d.el.textContent = text;
    d.el.className = `dmg ${kind}`;
    d.el.style.display = 'block';
  }

  updateDamageNumbers(dt) {
    if (!this.camera || !this.canvas) return;
    const W = this.canvas.clientWidth;
    const H = this.canvas.clientHeight;
    for (const d of this.numbers) {
      if (d.ttl <= 0) continue;
      d.life += dt;
      const t = d.life / d.ttl;
      if (t >= 1) {
        d.ttl = 0;
        d.el.style.display = 'none';
        continue;
      }
      // 往上飄、先彈大再縮回、最後淡出
      const v = this._v.set(d.x + d.dx * t, 2.4 + t * 1.6, d.z).project(this.camera);
      const sx = ((v.x + 1) / 2) * W;
      const sy = ((1 - v.y) / 2) * H;
      const pop = t < 0.15 ? 0.6 + (t / 0.15) * 0.7 : 1.3 - Math.min(0.3, (t - 0.15) * 1.5);
      d.el.style.transform = `translate(${sx}px, ${sy}px) translate(-50%, -50%) scale(${pop.toFixed(2)})`;
      d.el.style.opacity = t > 0.7 ? ((1 - t) / 0.3).toFixed(2) : '1';
    }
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
      fx.mat.opacity = (fx.peak ?? 0.85) * (1 - t) * (1 - t);
      // 刀光：從一側掃到另一側
      if (fx.rot0 !== undefined) fx.mesh.rotation.y = fx.rot0 + (fx.rot1 - fx.rot0) * ease;
    }

    this.lastDt = dt;
    this.petals.update(dt, this.camera);
    this.sparks.update(dt, this.camera);
    this.updateDamageNumbers(dt);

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
    this.pollenHalo.count = 0;
    this.pollenShadow.count = 0;
    this.petals.hideAll();
    this.sparks.hideAll();
    for (const d of this.numbers) {
      d.ttl = 0;
      d.el.style.display = 'none';
    }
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
