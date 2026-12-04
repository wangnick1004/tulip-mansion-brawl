/**
 * Three.js 畫面層。
 *
 * 這一層**只讀取**模擬狀態，不改它。所有遊戲邏輯都在 src/sim/。
 *
 * 模型由 Blender 產生（blender/build_assets.py），載入失敗時會自動
 * 退回方塊暫代版，遊戲照常可以玩。
 *
 * 牆與地板不是 Blender 資產，而是直接依 src/sim/arena.js 的碰撞資料生成。
 * 這是刻意的：那份資料同時是碰撞判定的依據，另外手刻一份模型會讓
 * 視覺與碰撞分家，玩家會撞到看不見的牆。
 *
 * 效能重點（企劃書 6.2）：
 *  - 球根與蚜蟲用 InstancedMesh，每種材質一次 draw call。
 *  - 渲染器用 WebGLRenderer，不用實驗性的 WebGPURenderer。
 */

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { ARENA, ROOMS, WALLS, QUIZ_STATIONS } from '../sim/arena.js';
import { BULB, INFECTION, LOW_HP_RATIO } from '../sim/constants.js';
import { currentRadius, showsSymptoms } from '../sim/simulation.js';
import { loadModels, splitByMaterial, cloneWithMaterials } from './assets.js';
import { Effects } from './effects.js';

const COLOR_HEX = {
  red: 0xd1434a,
  white: 0xf0ece4,
  yellow: 0xe8c54b,
  purple: 0x8d6bc4,
  pink: 0xe08ab0,
  orange: 0xe08a46,
  crimson: 0xa32b3c,
  magenta: 0xc4559e,
};

/** 感染時斑駁條紋的顏色——花青素被抑制後露出的底色 */
const STREAK_COLOR = 0xf4efe6;

/** 角色模型的基礎碰撞半徑，用來換算縮放 */
const BASE_RADIUS = 0.55;

/*
 * 血條。
 *
 * 試玩後發現畫面上完全沒有血量：玩家不知道自己快被打倒，也看不出哪個對手
 * 只剩一口氣，打或逃都無從判斷。血條是畫在 3D 場景裡的平面，跟著角色走，
 * 並且朝向鏡頭（俯角固定，所以只要轉一次）。
 *
 * 自己的血條永遠顯示；對手只在受過傷時顯示，滿血時不顯示，避免八條血條把畫面塞滿。
 */
const HP_BAR = {
  width: 2.1,
  height: 0.32,
  /** 血條離地高度，會再乘上角色的縮放 */
  lift: 2.5,
  self: 0xe8b84b,
  enemy: 0xe0745f,
  low: 0xff4a3d,
  /** 低於這個比例時改用警示色 */
  lowRatio: LOW_HP_RATIO, // 與「拔除」的斬殺門檻同一個數字：血條變紅＝拔除打 2 倍
};

/**
 * 相機取景。
 *
 * 不能用固定的相機位置：手機直式的畫面很窄，同一個距離下只看得到身邊
 * 一小塊，對手走到旁邊才會進畫面，這在對戰遊戲裡是致命的。
 *
 * 所以改成依畫面比例反推距離——先決定「至少要看到多大範圍」，
 * 再算出需要多遠。直式會被 DIST_MAX 擋住（否則角色會小到看不見），
 * 這也是為什麼會建議玩家轉成橫式。
 */
const CAMERA = {
  fov: 48,
  /** 俯角，從水平算起 */
  tiltDeg: 56,
  /**
   * 畫面「短邊」要涵蓋的半徑（世界單位）。
   *
   * 先前是固定要看到半寬 15、半深 11，在手機上整個場地縮得很小。
   * 實機回饋是「橫的玩視野太寬，角色太小」——手機 Safari 橫放時扣掉網址列與分頁列，
   * 遊戲只剩三百點左右高，固定的世界範圍塞進去，一朵花只剩十幾個像素。
   * 改成以短邊為準：不論直橫，短邊方向都看到大約 13 個單位，角色維持可辨識的大小。
   */
  halfShort: 6.5,
  /**
   * 每個世界單位最多佔幾個像素。大螢幕（桌機）用這個上限把視野放寬，
   * 不會因為上面的規則把畫面拉得過近；實際效果約等於先前的桌機視野。
   */
  maxPxPerUnit: 36,
  /** 角色長大時鏡頭跟著拉遠的比例：體型變兩倍，視野放寬 35% */
  growZoom: 0.35,
  distMax: 40,
  distMin: 8,
};
export class Scene {
  constructor(canvas) {
    this.canvas = canvas;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    // 手機的 devicePixelRatio 常常是 3，照單全收等於多畫好幾倍的像素。
    // 這個場景是低多邊形，瓶頸在填充率，所以觸控裝置降到 1.5。
    const coarse = matchMedia('(pointer: coarse)').matches;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, coarse ? 1.5 : 2));

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x1a1410);
    this.scene.fog = new THREE.Fog(0x1a1410, 40, 90);

    this.camera = new THREE.PerspectiveCamera(CAMERA.fov, 1, 0.1, 300);
    /** 由畫面比例算出的相機高度與後退量，resize 時重算 */
    this.camHeight = 17;
    this.camBack = 12;

    this.models = {};
    /** playerId -> { root, materials } */
    this.playerMeshes = new Map();
    this.buildHpBarResources();
    /** 球根與蚜蟲各自的 InstancedMesh 陣列（每種材質一個） */
    this.bulbInstances = [];
    this.aphidInstances = [];
    this.stationNodes = [];

    this._dummy = new THREE.Object3D();
    this.raycaster = new THREE.Raycaster();
    this.groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

    this.buildLights();
    this.buildFloor();
    this.buildWalls();

    /** 攻擊範圍指示與各種特效 */
    this.effects = new Effects(this.scene);
    /** 這一幀的鏡頭震動位移 */
    this.shakeOffset = { x: 0, z: 0 };

    this.resize();
    addEventListener('resize', () => this.resize());
    // 手機轉向時 resize 不一定會即時帶到新的尺寸，補一次
    addEventListener('orientationchange', () => setTimeout(() => this.resize(), 200));
    // Safari 的工具列收合時只會動 visualViewport，不一定觸發 window 的 resize
    visualViewport?.addEventListener('resize', () => this.resize());
  }

  /** 載入 Blender 資產，然後建出需要它們的物件。遊戲開始前呼叫一次。 */
  async loadAssets() {
    this.models = await loadModels();
    this.buildStations();
    this.buildBulbs();
    this.buildAphids();
  }

  buildLights() {
    this.scene.add(new THREE.AmbientLight(0xffe9d0, 0.55));

    const key = new THREE.DirectionalLight(0xfff0d8, 1.1);
    key.position.set(18, 34, 12);
    this.scene.add(key);

    const fill = new THREE.DirectionalLight(0x9fb4d8, 0.35);
    fill.position.set(-20, 18, -14);
    this.scene.add(fill);
  }

  buildFloor() {
    const base = new THREE.Mesh(
      new THREE.PlaneGeometry(ARENA.width, ARENA.depth),
      new THREE.MeshStandardMaterial({ color: 0x3d3023, roughness: 0.95 }),
    );
    base.rotation.x = -Math.PI / 2;
    this.scene.add(base);

    // 四個區域各自的地板色，讓玩家一眼看出自己在哪個房間
    const tint = {
      greenhouse: 0x3f4a30,
      hall: 0x55412f,
      cellar: 0x33291f,
      exchange: 0x5a4733,
    };
    for (const r of ROOMS) {
      const w = r.max[0] - r.min[0];
      const d = r.max[1] - r.min[1];
      const mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(w, d),
        new THREE.MeshStandardMaterial({ color: tint[r.id], roughness: 0.95 }),
      );
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set((r.min[0] + r.max[0]) / 2, 0.02, (r.min[1] + r.max[1]) / 2);
      this.scene.add(mesh);
    }
  }

  /**
   * 牆與室內擺設。
   *
   * 幾何直接依 src/sim/arena.js 的碰撞資料生成，所以看到的牆就是會撞到的牆。
   *
   * 同一種材質的方塊全部合併成一個幾何再送 GPU：18 道牆原本是 18 次
   * draw call，合併後只剩 2 次。教室的舊電腦很吃這個。
   */
  buildWalls() {
    const wallMat = new THREE.MeshStandardMaterial({ color: 0x6d5742, roughness: 0.85 });
    const propMat = new THREE.MeshStandardMaterial({ color: 0x7d6349, roughness: 0.8 });

    const wallGeos = [];
    const propGeos = [];

    for (const w of WALLS) {
      // 牆高 2.6，室內擺設只有 0.9，避免俯視角被傢俱擋住玩家
      const height = w.prop ? 0.9 : 2.6;
      const sx = w.max[0] - w.min[0];
      const sz = w.max[1] - w.min[1];

      const geo = new THREE.BoxGeometry(sx, height, sz);
      geo.translate((w.min[0] + w.max[0]) / 2, height / 2, (w.min[1] + w.max[1]) / 2);
      (w.prop ? propGeos : wallGeos).push(geo);
    }

    for (const [geos, mat] of [
      [wallGeos, wallMat],
      [propGeos, propMat],
    ]) {
      if (geos.length === 0) continue;
      const merged = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
      this.scene.add(new THREE.Mesh(merged, mat));
    }
  }

  buildStations() {
    this.stationNodes = [];

    for (const s of QUIZ_STATIONS) {
      const advanced = s.tier === 'advanced';
      let node;

      if (this.models.station) {
        // 每一台都要有自己的銅條材質，才能各自發光
        const { root, materials } = cloneWithMaterials(this.models.station, ['Brass', 'Wood']);
        if (advanced && materials.Wood) materials.Wood.color.setHex(0x6b4f2a);
        node = { root, glow: materials.Brass ?? null };
      } else {
        const mat = new THREE.MeshStandardMaterial({
          color: advanced ? 0xe8b84b : 0x6fa8c4,
          emissive: advanced ? 0x6a4f12 : 0x1d3c4c,
          roughness: 0.5,
        });
        const mesh = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.3, 1.2, 12), mat);
        mesh.position.y = 0.6;
        const root = new THREE.Group();
        root.add(mesh);
        node = { root, glow: mat };
      }

      if (node.glow) {
        node.glow.emissive = new THREE.Color(advanced ? 0x8a6a1e : 0x6a5a2a);
        node.glow.emissiveIntensity = 0;
      }

      node.root.position.set(s.pos[0], 0, s.pos[1]);
      this.scene.add(node.root);
      this.stationNodes.push(node);
    }
  }

  buildBulbs() {
    const fallback = () => [
      {
        geometry: new THREE.SphereGeometry(0.32, 10, 8),
        material: new THREE.MeshStandardMaterial({ color: 0xd8c48a, roughness: 0.7 }),
      },
    ];

    const parts = this.models.bulb ? splitByMaterial(this.models.bulb) : fallback();
    this.bulbInstances = this.makeInstanced(parts, BULB.maxOnGround);
  }

  buildAphids() {
    const fallback = () => [
      {
        geometry: new THREE.SphereGeometry(0.22, 8, 6),
        material: new THREE.MeshStandardMaterial({ color: 0x8fc46a, roughness: 0.6 }),
      },
    ];

    const parts = this.models.aphid ? splitByMaterial(this.models.aphid) : fallback();
    this.aphidInstances = this.makeInstanced(parts, INFECTION.aphidCount);
  }

  /** 把「每種材質一組幾何」轉成 InstancedMesh，共用同一組變換矩陣 */
  makeInstanced(parts, maxCount) {
    return parts.map(({ geometry, material }) => {
      const mesh = new THREE.InstancedMesh(geometry, material, maxCount);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.count = 0;
      mesh.frustumCulled = false; // 實例散布全場，整體剔除會誤判
      this.scene.add(mesh);
      return mesh;
    });
  }

  /** 血條共用的幾何與材質：八個玩家共用，不各自建立 */
  buildHpBarResources() {
    const tilt = THREE.MathUtils.degToRad(CAMERA.tiltDeg);

    this.hpBgGeo = new THREE.PlaneGeometry(HP_BAR.width + 0.08, HP_BAR.height + 0.08);
    // 填充條以左緣為原點，縮放 x 就是血量比例
    this.hpFillGeo = new THREE.PlaneGeometry(HP_BAR.width, HP_BAR.height);
    this.hpFillGeo.translate(HP_BAR.width / 2, 0, 0);

    const base = { transparent: true, depthTest: false, depthWrite: false };
    this.hpBgMat = new THREE.MeshBasicMaterial({ ...base, color: 0x140f0c, opacity: 0.75 });
    this.hpMats = {
      self: new THREE.MeshBasicMaterial({ ...base, color: HP_BAR.self }),
      enemy: new THREE.MeshBasicMaterial({ ...base, color: HP_BAR.enemy }),
      low: new THREE.MeshBasicMaterial({ ...base, color: HP_BAR.low }),
    };
    this.hpTilt = -tilt;
  }

  createHpBar() {
    const group = new THREE.Group();
    group.rotation.x = this.hpTilt; // 面向鏡頭

    const bg = new THREE.Mesh(this.hpBgGeo, this.hpBgMat);
    bg.renderOrder = 20;
    const fill = new THREE.Mesh(this.hpFillGeo, this.hpMats.enemy);
    fill.position.set(-HP_BAR.width / 2, 0, 0.001);
    fill.renderOrder = 21;

    group.add(bg, fill);
    group.visible = false;
    this.scene.add(group);
    return { group, fill };
  }

  syncHpBar(entry, p, isSelf) {
    const bar = entry.hp;
    const max = Math.max(1, p.maxHp);
    const ratio = THREE.MathUtils.clamp(p.hp / max, 0, 1);

    bar.group.visible = p.alive && (isSelf || ratio < 0.999);
    if (!bar.group.visible) return;

    const scale = currentRadius(p) / BASE_RADIUS;
    bar.group.position.set(p.x, HP_BAR.lift * scale, p.z);
    bar.fill.scale.x = Math.max(0.001, ratio);
    bar.fill.material =
      ratio <= HP_BAR.lowRatio ? this.hpMats.low : isSelf ? this.hpMats.self : this.hpMats.enemy;
  }

  /**
   * 擬人化鬱金香。
   *
   * Petal 與 PetalStreak 兩種材質要各自複製一份，否則改一個玩家的花色
   * 會讓全場一起變色。感染時只把 PetalStreak 轉成淡色，花瓣上就會出現
   * 不規則的斑駁條紋——這正是「碎色」的樣子。
   */
  createPlayerMesh(player) {
    const hex = COLOR_HEX[player.color] ?? 0xd1434a;

    if (!this.models.tulip) return this.createFallbackMesh(hex);

    const { root, materials } = cloneWithMaterials(this.models.tulip, ['Petal', 'PetalStreak']);
    if (materials.Petal) materials.Petal.color.setHex(hex);
    if (materials.PetalStreak) materials.PetalStreak.color.setHex(hex);

    this.scene.add(root);
    return {
      root,
      petal: materials.Petal ?? null,
      streak: materials.PetalStreak ?? null,
      baseColor: hex,
    };
  }

  /** 模型載不進來時的方塊暫代版 */
  createFallbackMesh(hex) {
    const root = new THREE.Group();

    const stem = new THREE.Mesh(
      new THREE.BoxGeometry(0.22, 1.1, 0.22),
      new THREE.MeshStandardMaterial({ color: 0x5f8a44, roughness: 0.8 }),
    );
    stem.position.y = 0.55;
    root.add(stem);

    const petalMat = new THREE.MeshStandardMaterial({ color: hex, roughness: 0.6 });
    const head = new THREE.Mesh(new THREE.ConeGeometry(0.46, 0.8, 8), petalMat);
    head.position.y = 1.45;
    root.add(head);

    const nose = new THREE.Mesh(
      new THREE.BoxGeometry(0.16, 0.16, 0.42),
      new THREE.MeshStandardMaterial({ color: 0xf2e9df }),
    );
    nose.position.set(0, 1.45, 0.42);
    root.add(nose);

    this.scene.add(root);
    return { root, petal: petalMat, streak: null, baseColor: hex };
  }

  /**
   * 每幀同步一次狀態到畫面。
   * @param {number} dt 這一幀經過的秒數，特效推進用
   */
  sync(state, selfId, dt = 0) {
    const self = state.players.find((p) => p.id === selfId);
    this.effects.updateAim(state, self);
    this.shakeOffset = this.effects.update(dt);

    this.syncPlayers(state, selfId);
    this.syncInstances(this.bulbInstances, state.bulbs, (b) => {
      this._dummy.position.set(b.x, 0, b.z);
      this._dummy.rotation.set(0, 0, 0);
      this._dummy.scale.setScalar(state.tick < b.pickupAt ? 0.6 : 1);
    });
    this.syncInstances(this.aphidInstances, state.aphids, (a) => {
      const carrying = state.tick < a.viruliferousUntil;
      this._dummy.position.set(a.x, carrying ? 1.9 : 1.5, a.z);
      // 讓蚜蟲面向飛行方向，口針才看得出來朝哪裡
      this._dummy.rotation.set(0, Math.atan2(a.vx, a.vz), 0);
      this._dummy.scale.setScalar(carrying ? 1.35 : 1);
    });
    this.syncStations(state, selfId);
    this.syncCamera(state, selfId);
  }

  syncPlayers(state, selfId) {
    for (const p of state.players) {
      let entry = this.playerMeshes.get(p.id);
      if (!entry) {
        entry = this.createPlayerMesh(p);
        entry.hp = this.createHpBar();
        this.playerMeshes.set(p.id, entry);
      }

      this.syncHpBar(entry, p, p.id === selfId);
      entry.root.visible = p.alive;
      if (!p.alive) continue;

      const r = currentRadius(p);
      entry.root.position.set(p.x, 0, p.z);
      entry.root.scale.setScalar(r / BASE_RADIUS);
      entry.root.rotation.y = Math.atan2(p.ax, p.az);

      // 斑駁花紋：白、黃品種不顯症狀（隱性帶原），所以這裡會是 false
      const sick = showsSymptoms(state, p);
      if (entry.streak) {
        entry.streak.color.setHex(sick ? STREAK_COLOR : entry.baseColor);
      } else if (entry.petal) {
        // 暫代版沒有分條紋材質，整朵換色
        entry.petal.color.setHex(sick ? STREAK_COLOR : entry.baseColor);
      }

      // 答題中與無敵狀態：花朵半透明
      const shielded = !!p.quiz || state.tick < p.invulnUntil;
      for (const mat of [entry.petal, entry.streak]) {
        if (!mat) continue;
        mat.transparent = shielded;
        mat.opacity = shielded ? 0.45 : 1;
      }
    }
  }

  /**
   * 更新一組 InstancedMesh。
   * 同一個模型拆成多種材質時，每個 InstancedMesh 共用同一組變換。
   */
  syncInstances(meshes, items, setDummy) {
    if (meshes.length === 0) return;
    const max = meshes[0].instanceMatrix.count;
    const n = Math.min(items.length, max);

    for (let i = 0; i < n; i++) {
      setDummy(items[i]);
      this._dummy.updateMatrix();
      for (const mesh of meshes) mesh.setMatrixAt(i, this._dummy.matrix);
    }
    for (const mesh of meshes) {
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  syncStations(state, selfId) {
    for (let i = 0; i < this.stationNodes.length; i++) {
      const node = this.stationNodes[i];
      const st = state.stations[i];
      const cd = st.cooldown.get(selfId) ?? 0;
      const ready = !st.occupiedBy && state.tick >= cd;

      if (node.glow) node.glow.emissiveIntensity = ready ? 0.9 : 0.05;
      node.root.position.y = ready ? Math.sin(state.tick * 0.08) * 0.06 : 0;
    }
  }

  /**
   * 跟隨玩家，但把視野夾在場地範圍內。
   *
   * 不夾的話，玩家走到角落時畫面會有一大片場地外的虛空——手機直式尤其明顯，
   * 因為相機被拉得比較遠。夾制之後，靠邊時相機會停住，角色往畫面邊緣移動，
   * 這是俯視角遊戲的標準做法。
   */
  syncCamera(state, selfId) {
    const self = state.players.find((p) => p.id === selfId);
    if (!self) return;

    // 長大後視野跟著放寬一點，否則大角色會塞滿畫面
    const r = currentRadius(self);
    if (Math.abs(r - (this.framedRadius ?? 0)) > 0.02) this.updateCameraFraming(r);

    const tx = clampToArena(self.x, ARENA.halfWidth, this.viewHalfW);
    const tz = clampToArena(self.z, ARENA.halfDepth, this.viewHalfD);

    // 命中與被打時鏡頭會小幅晃動，讓打擊有重量
    const sx = tx + this.shakeOffset.x;
    const sz = tz + this.shakeOffset.z;

    this.camera.position.set(sx, this.camHeight, sz + this.camBack);
    this.camera.lookAt(sx, 1.2, sz);
  }

  /**
   * 依畫面比例算出相機該放多遠。
   *
   * 分別算出「看得到最小半寬」與「看得到最小半深」各需要多遠，取較大者，
   * 再夾在上下限之間。寬螢幕由深度決定，窄螢幕（手機直式）由寬度決定，
   * 而且通常會頂到上限。
   */
  updateCameraFraming(radius = BASE_RADIUS) {
    const aspect = this.camera.aspect;
    const vHalf = Math.tan(THREE.MathUtils.degToRad(CAMERA.fov) / 2);
    const hHalf = vHalf * aspect;

    // 短邊要看到的半徑：手機用固定值；大螢幕依像素上限放寬
    const shortPx = Math.min(this.canvas.clientWidth || 1, this.canvas.clientHeight || 1);
    const growth = 1 + (radius / BASE_RADIUS - 1) * CAMERA.growZoom;
    const halfShort = Math.max(CAMERA.halfShort, shortPx / 2 / CAMERA.maxPxPerUnit) * growth;

    // 直式由寬度決定，橫式由高度決定
    const dist = THREE.MathUtils.clamp(
      aspect < 1 ? halfShort / hHalf : halfShort / vHalf,
      CAMERA.distMin,
      CAMERA.distMax,
    );

    const tilt = THREE.MathUtils.degToRad(CAMERA.tiltDeg);
    this.camHeight = dist * Math.sin(tilt);
    this.camBack = dist * Math.cos(tilt);
    this.framedRadius = radius;

    // 畫面大約蓋到地面上多大一塊，用來夾制鏡頭不要照到場地外。
    // 俯角讓實際範圍是梯形，這裡取近似值就夠用了。
    this.viewHalfW = dist * hHalf;
    this.viewHalfD = dist * vHalf;
  }

  /** 螢幕座標轉地面座標，用來做滑鼠瞄準 */
  screenToGround(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const hit = new THREE.Vector3();
    const ok = this.raycaster.ray.intersectPlane(this.groundPlane, hit);
    return ok ? { x: hit.x, z: hit.z } : null;
  }

  /**
   * 依 canvas 實際的盒子大小設定渲染尺寸。
   *
   * 不能用 innerWidth/innerHeight：手機 Safari 的工具列會收合，兩者和
   * 真正看得到的區域對不上，畫面上下就會被切掉。canvas 的尺寸由 CSS 的
   * 100dvh 決定，讀它的 clientWidth/clientHeight 才是正確的。
   */
  resize() {
    const w = this.canvas.clientWidth || 1;
    const h = this.canvas.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.updateCameraFraming(this.framedRadius ?? BASE_RADIUS);
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }
}

/**
 * 把鏡頭中心夾在場地內。
 * 畫面比場地還大時（極端的寬螢幕）就回到正中央，不然會左右跳動。
 */
function clampToArena(value, arenaHalf, viewHalf) {
  const limit = arenaHalf - viewHalf;
  if (limit <= 0) return 0;
  return THREE.MathUtils.clamp(value, -limit, limit);
}
