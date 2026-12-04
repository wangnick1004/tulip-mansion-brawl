/**
 * 粒子系統：花瓣、火花、花粉。
 *
 * 每一種粒子是一個 InstancedMesh（一次 draw call），用固定大小的環狀緩衝區：
 * 滿了就覆蓋最舊的，不會無限增加，也不在遊戲中途配置記憶體——手機上不會因此卡頓。
 *
 * 粒子只是畫面效果，完全不影響模擬。
 */

import * as THREE from 'three';

export class ParticlePool {
  /**
   * @param {THREE.Scene} scene
   * @param {THREE.BufferGeometry} geometry
   * @param {object} opts
   * @param {number} opts.max 最多同時幾顆
   * @param {THREE.Blending} [opts.blending]
   * @param {boolean} [opts.faceCamera] 永遠朝向鏡頭（火花）；否則隨機翻轉（花瓣）
   */
  constructor(scene, geometry, { max = 300, blending = THREE.NormalBlending, faceCamera = false, scale = 1 } = {}) {
    this.max = max;
    /** 整組粒子的大小倍率：手機上鏡頭較遠，粒子太小會看不見 */
    this.scale = scale;
    this.faceCamera = faceCamera;
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending,
    });
    this.mesh = new THREE.InstancedMesh(geometry, mat, max);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 6;
    this.mesh.count = max;
    const white = new THREE.Color(1, 1, 1);
    for (let i = 0; i < max; i++) this.mesh.setColorAt(i, white);
    scene.add(this.mesh);

    // 每顆粒子的狀態（結構陣列，避免每幀建立物件）
    this.p = new Float32Array(max * 3);
    this.v = new Float32Array(max * 3);
    this.rot = new Float32Array(max * 3);
    this.spin = new Float32Array(max * 3);
    this.life = new Float32Array(max);
    this.ttl = new Float32Array(max);
    this.size = new Float32Array(max);
    this.grav = new Float32Array(max);
    this.drag = new Float32Array(max);
    this.cursor = 0;

    this._m = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._e = new THREE.Euler();
    this._s = new THREE.Vector3();
    this._t = new THREE.Vector3();
    this._c = new THREE.Color();
    this.hideAll();
  }

  hideAll() {
    this._m.makeScale(0, 0, 0);
    for (let i = 0; i < this.max; i++) {
      this.life[i] = 1;
      this.ttl[i] = 0;
      this.mesh.setMatrixAt(i, this._m);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  /**
   * 放出一顆粒子。
   * @param {object} o
   */
  emit({ x, y, z, vx = 0, vy = 0, vz = 0, color = 0xffffff, size = 0.2, ttl = 0.6, gravity = 0, drag = 0 }) {
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % this.max;
    this.p.set([x, y, z], i * 3);
    this.v.set([vx, vy, vz], i * 3);
    this.rot.set([Math.random() * 6.28, Math.random() * 6.28, Math.random() * 6.28], i * 3);
    this.spin.set([(Math.random() - 0.5) * 12, (Math.random() - 0.5) * 12, (Math.random() - 0.5) * 12], i * 3);
    this.life[i] = 0;
    this.ttl[i] = ttl;
    this.size[i] = size * this.scale;
    this.grav[i] = gravity;
    this.drag[i] = drag;
    this.mesh.setColorAt(i, this._c.setHex(color));
    this.mesh.instanceColor.needsUpdate = true;
  }

  /** @param {number} dt @param {THREE.Camera} camera */
  update(dt, camera) {
    let any = false;
    for (let i = 0; i < this.max; i++) {
      if (this.ttl[i] <= 0) continue;
      this.life[i] += dt;
      const t = this.life[i] / this.ttl[i];
      if (t >= 1) {
        this.ttl[i] = 0;
        this._m.makeScale(0, 0, 0);
        this.mesh.setMatrixAt(i, this._m);
        any = true;
        continue;
      }
      const k = i * 3;
      const damp = Math.max(0, 1 - this.drag[i] * dt);
      this.v[k] *= damp;
      this.v[k + 1] = this.v[k + 1] * damp - this.grav[i] * dt;
      this.v[k + 2] *= damp;
      this.p[k] += this.v[k] * dt;
      this.p[k + 1] = Math.max(0.05, this.p[k + 1] + this.v[k + 1] * dt);
      this.p[k + 2] += this.v[k + 2] * dt;

      if (this.faceCamera) {
        this._q.copy(camera.quaternion);
      } else {
        this.rot[k] += this.spin[k] * dt;
        this.rot[k + 1] += this.spin[k + 1] * dt;
        this.rot[k + 2] += this.spin[k + 2] * dt;
        this._q.setFromEuler(this._e.set(this.rot[k], this.rot[k + 1], this.rot[k + 2]));
      }
      // 先放大一點再縮小消失：出現時有「爆開」的感覺
      const grow = t < 0.15 ? t / 0.15 : 1;
      const s = this.size[i] * grow * (1 - t * t);
      this._s.set(s, s, s);
      this._t.set(this.p[k], this.p[k + 1], this.p[k + 2]);
      this._m.compose(this._t, this._q, this._s);
      this.mesh.setMatrixAt(i, this._m);
      any = true;
    }
    if (any) this.mesh.instanceMatrix.needsUpdate = true;
  }
}

/** 花瓣形狀：拉長的菱形，翻轉時會閃出不同的寬度 */
export function petalGeometry() {
  const g = new THREE.BufferGeometry();
  const v = new Float32Array([0, 0.5, 0, -0.32, 0, 0, 0, -0.5, 0, 0.32, 0, 0]);
  g.setAttribute('position', new THREE.BufferAttribute(v, 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
}

/** 火花：四角星，朝向鏡頭 */
export function sparkGeometry() {
  const pts = [];
  for (let i = 0; i < 8; i++) {
    const r = i % 2 === 0 ? 0.5 : 0.16;
    const a = (i / 8) * Math.PI * 2;
    pts.push(new THREE.Vector2(Math.cos(a) * r, Math.sin(a) * r));
  }
  return new THREE.ShapeGeometry(new THREE.Shape(pts));
}
