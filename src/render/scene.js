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
import { BULB, INFECTION, LOW_HP_RATIO, QUIZ } from '../sim/constants.js';
import { attackReach, currentRadius, isInfected, showsSymptoms } from '../sim/simulation.js';
import { loadModels, splitByMaterial, cloneWithMaterials } from './assets.js';
import { Effects, TULIP_HEX } from './effects.js';

const COLOR_HEX = TULIP_HEX;

/**
 * 場景配色：明亮的春日花園。
 * 實機回饋希望「配色調亮，有花朵繁榮的樣子」，原本是深咖啡色的豪宅。
 */
const PALETTE = {
  sky: 0xfbefe4,
  lawn: 0x9fcf78,
  floor: 0xf2e4cf,
  rooms: {
    greenhouse: 0xc6e6a4, // 溫室：嫩綠
    hall: 0xf8e6cc, // 大廳：淺木地板
    cellar: 0xead6b8, // 地窖：沙色
    exchange: 0xf9dde4, // 交易廳：淡粉
  },
  wall: 0xfff6ec,
  prop: 0xd8a878,
  blooms: [0xf05a7e, 0xffd23f, 0xff8fb1, 0xb07ce8, 0xff9a52, 0xffffff, 0xe8344e],
};

/**
 * 牆與擺設的高度。
 *
 * 牆原本 2.6 高：鏡頭從南邊斜看，站在牆北側的角色下半身與攻擊扇形會被牆擋住
 * （實機截圖：角色站在門口，扇形整個被牆蓋掉）。降到 1.2，最多只遮到腳。
 * 擺設更矮，俯視角不會被傢俱擋住。
 */
const WALL_HEIGHT = 1.2;
const PROP_HEIGHT = 0.7;

/** 陰影相機的半徑（世界單位），跟著鏡頭移動 */
const SHADOW = { half: 20 };

/**
 * 角色動畫的時間長度（秒）。全部只是畫面效果，不影響判定。
 */
const ANIM = {
  attack: 0.34, // 揮擊：莖伸長成鞭子甩過去（每次換邊）
  shoot: 0.32, // 花粉：往上一伸再「噗」地噴出去
  spin: 0.55, // 旋風：跳起來轉兩圈，花瓣張開
  hit: 0.2, // 被打：閃紅、壓扁
  fall: 0.75, // 被擊倒：往後倒下、縮小消失
  pop: 0.35, // 重生：從地上彈出來
};

/** 感染時斑駁條紋的顏色——花青素被抑制後露出的底色 */
const STREAK_COLOR = 0xf4efe6;

/** 打擊停頓（秒）：命中瞬間攻擊者與被打者一起定格，打擊才有重量 */
const HITSTOP = { hit: 0.07, ko: 0.14 };

/** 擊退：命中時被打者往後滑一小段（畫面效果，位置判定不變） */
const KNOCKBACK = { speed: 5.5, decay: 12 };

/** 莖鞭：幾節組成，越後面的節越晚跟上，甩起來才像鞭子 */
const WHIP = { segments: 8, lag: 0.22, sweep: 1.25, height: 0.8 };

/**
 * 碎色條紋的著色器：沿著花瓣由上往下的羽毛狀火焰紋。
 * 真實的鬱金香碎色病是花青素分布不均，露出白色或黃色的底，
 * 呈現從花瓣邊緣往中間的「火焰」與「羽毛」狀條紋。
 */
const STREAK_VERT = `
varying vec3 vPos;
varying vec3 vNormal;
void main() {
  vPos = position;
  vNormal = normalize(normalMatrix * normal);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const STREAK_FRAG = `
uniform float uReveal;
uniform float uOpacity;
uniform float uTime;
uniform vec3 uColor;
varying vec3 vPos;
varying vec3 vNormal;
void main() {
  float a = atan(vPos.x, vPos.z);
  float h = clamp((vPos.y - 1.04) / 0.81, 0.0, 1.0);
  // 粗火焰：從花瓣上緣往下伸，長短不一
  float wave = sin(a * 6.0 + sin(h * 7.0 + a * 2.0) * 0.9);
  float flame = smoothstep(0.15, 0.6, wave) * smoothstep(1.0 - uReveal * 1.1, 1.0 - uReveal * 0.6 + 0.15, h);
  // 細羽毛紋
  float feather = smoothstep(0.55, 0.95, sin(a * 23.0 + h * 6.0 + sin(a * 5.0) * 2.0));
  float m = max(flame, feather * smoothstep(0.25, 0.7, h) * uReveal * 0.85);
  if (m < 0.05) discard;
  float light = 0.6 + 0.4 * max(0.0, dot(normalize(vNormal), normalize(vec3(0.3, 1.0, 0.5))));
  float shimmer = 0.92 + 0.08 * sin(uTime * 3.0 + h * 8.0);
  gl_FragColor = vec4(uColor * light * shimmer, m * uOpacity);
}`;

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
/** 角色不能躲在這些 HUD 面板後面（見 keepSelfOnScreen） */
const HUD_OBSTACLES = [
  '#topbar',
  '#topright',
  '#chat-dock',
  '#cards',
  '#moves',
  '#btn-interact',
  '#btn-spin',
  '#btn-shoot',
  '#btn-attack',
];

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
  /**
   * 俯角，從水平算起。56 度時角色幾乎只看得到頭頂；52 度看得到花的側面，
   * 角色比較有立體感，也還不會被牆擋住。
   */
  tiltDeg: 52,
  /** 鏡頭往面向的方向偏多少（世界單位） */
  lookAhead: 1.6,
  /** 平滑跟隨的速度，越大越緊 */
  followRate: 7,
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
    this.maxPixelRatio = Math.min(devicePixelRatio, coarse ? 1.5 : 2);
    this.renderer.setPixelRatio(this.maxPixelRatio);

    /*
     * 光影：即時陰影 + 色調映射。
     *  - 陰影只有一盞主光會投射，陰影範圍跟著鏡頭走（見 syncShadow），
     *    所以一張陰影貼圖就夠，手機用 1024、桌機 2048 且邊緣柔化。
     *  - Neutral 色調映射讓明亮的花園不會過曝，顏色又不像 ACES 那樣偏黃偏暗。
     */
    this.coarse = coarse;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = coarse ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.05;

    this.scene = new THREE.Scene();
    // 明亮的花園：淡奶油色的天空，遠處融進霧裡
    this.scene.background = new THREE.Color(PALETTE.sky);
    this.scene.fog = new THREE.Fog(PALETTE.sky, 45, 95);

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
    this.buildGarden();
    this.buildPetals();

    /** 攻擊範圍指示與各種特效 */
    this.effects = new Effects(this.scene, this.camera, this.canvas);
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
    // 天空與草地的半球光讓陰影面也帶一點綠與暖色，整體比較明亮
    // 補光壓低、主光加強：有明暗對比，陰影才看得出來
    this.scene.add(new THREE.HemisphereLight(0xfff6e8, 0xa9d08a, 0.6));
    this.scene.add(new THREE.AmbientLight(0xfff1e0, 0.15));

    const key = new THREE.DirectionalLight(0xfff1d6, 2.1);
    key.position.set(18, 34, 12);
    key.castShadow = true;
    const size = this.coarse ? 1024 : 2048;
    key.shadow.mapSize.set(size, size);
    // 陰影相機只涵蓋鏡頭周圍，解析度才夠；範圍要大於手機橫放時的可視區
    const cam = key.shadow.camera;
    cam.left = -SHADOW.half;
    cam.right = SHADOW.half;
    cam.top = SHADOW.half;
    cam.bottom = -SHADOW.half;
    cam.near = 1;
    cam.far = 90;
    key.shadow.bias = -0.0006;
    key.shadow.normalBias = 0.03;
    key.shadow.radius = 3;
    this.scene.add(key, key.target);
    this.keyLight = key;

    const fill = new THREE.DirectionalLight(0xffd6e4, 0.4);
    fill.position.set(-20, 18, -14);
    this.scene.add(fill);
  }

  buildFloor() {
    // 豪宅外面是一大片草地，鏡頭靠邊時看到的是花園，不是虛空
    const lawn = new THREE.Mesh(
      new THREE.PlaneGeometry(ARENA.width + 80, ARENA.depth + 80),
      new THREE.MeshLambertMaterial({ color: PALETTE.lawn }),
    );
    lawn.rotation.x = -Math.PI / 2;
    lawn.position.y = -0.02;
    lawn.receiveShadow = true;
    this.scene.add(lawn);

    /*
     * 室內地板：走廊底色＋四個房間各自的顏色，合併成**一個**網格、一次 draw call。
     *
     * 地板佔滿整個畫面，是最吃「填充率」的東西，手機的瓶頸就在這裡：
     * 改用 Lambert（比 Standard 便宜很多的光照）並用頂點色區分房間。
     * 再貼一張很淡的磁磚紋理（世界座標 2×2 一格），移動時才有「在地上跑」的參照。
     */
    const parts = [];
    const addPlane = (cx, cz, w, d, y, hex) => {
      const g = new THREE.PlaneGeometry(w, d);
      g.rotateX(-Math.PI / 2);
      g.translate(cx, y, cz);
      const pos = g.attributes.position;
      const uv = g.attributes.uv;
      const col = new THREE.Color(hex);
      const colors = new Float32Array(pos.count * 3);
      for (let i = 0; i < pos.count; i++) {
        uv.setXY(i, pos.getX(i) / 2, pos.getZ(i) / 2);
        colors.set([col.r, col.g, col.b], i * 3);
      }
      g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      parts.push(g);
    };
    addPlane(0, 0, ARENA.width, ARENA.depth, 0, PALETTE.floor);
    // 四個區域各自的地板色，讓玩家一眼看出自己在哪個房間
    for (const r of ROOMS) {
      const w = r.max[0] - r.min[0];
      const d = r.max[1] - r.min[1];
      addPlane((r.min[0] + r.max[0]) / 2, (r.min[1] + r.max[1]) / 2, w, d, 0.02, PALETTE.rooms[r.id]);
    }
    const floor = new THREE.Mesh(
      mergeGeometries(parts, false),
      new THREE.MeshLambertMaterial({ vertexColors: true, map: this.makeTileTexture() }),
    );
    floor.receiveShadow = true;
    this.scene.add(floor);
  }

  /** 很淡的磁磚紋理：白底、細縫、一點點雜訊。乘上地板色之後只剩隱約的格線 */
  makeTileTexture() {
    const N = 128;
    const c = document.createElement('canvas');
    c.width = c.height = N;
    const g = c.getContext('2d');
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, N, N);
    const rand = mulberry(3);
    for (let i = 0; i < 900; i++) {
      g.fillStyle = `rgba(120,90,70,${0.02 + rand() * 0.03})`;
      g.fillRect(rand() * N, rand() * N, 2, 2);
    }
    g.fillStyle = 'rgba(110,80,60,0.13)';
    g.fillRect(0, 0, N, 2);
    g.fillRect(0, 0, 2, N);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy());
    return tex;
  }

  /**
   * 花園裝飾：牆頂的花箱、擺設上的盆花、豪宅外的花圃。
   *
   * 全部放在**走不到的地方**（牆上、擺設上、場地外），不會和球根、蚜蟲混淆，
   * 也不會讓玩家以為那裡有東西可以撿。花莖與花朵各一個 InstancedMesh，
   * 七百多朵花只多兩次 draw call。
   */
  buildGarden() {
    const spots = [];
    const rand = mulberry(7);

    // 牆頂：沿著牆的長邊每 0.9 單位一朵
    for (const w of WALLS) {
      const sx = w.max[0] - w.min[0];
      const sz = w.max[1] - w.min[1];
      const y = w.prop ? PROP_HEIGHT : WALL_HEIGHT;
      const along = sx >= sz ? 'x' : 'z';
      const len = Math.max(sx, sz);
      const rows = w.prop ? Math.max(1, Math.floor(Math.min(sx, sz) / 0.5)) : 1;
      for (let i = 0.3; i < len; i += 0.6) {
        for (let r = 0; r < rows; r++) {
          const across = rows === 1 ? 0.5 : (r + 0.5) / rows;
          const x = along === 'x' ? w.min[0] + i : w.min[0] + sx * across;
          const z = along === 'x' ? w.min[1] + sz * across : w.min[1] + i;
          spots.push([x + (rand() - 0.5) * 0.2, y, z + (rand() - 0.5) * 0.2]);
        }
      }
    }

    // 場地外的花圃：一圈一圈往外撒
    for (let i = 0; i < 520; i++) {
      const x = (rand() - 0.5) * (ARENA.width + 50);
      const z = (rand() - 0.5) * (ARENA.depth + 50);
      if (Math.abs(x) < ARENA.halfWidth + 1.2 && Math.abs(z) < ARENA.halfDepth + 1.2) continue;
      spots.push([x, 0, z]);
    }

    const n = spots.length;
    // 刻意做得又小又圓（像雛菊），和玩家的鬱金香造型明顯不同，不會被當成角色
    const stemGeo = new THREE.CylinderGeometry(0.025, 0.03, 0.26, 5);
    stemGeo.translate(0, 0.13, 0);
    const bloomGeo = new THREE.SphereGeometry(0.13, 7, 5);
    bloomGeo.scale(1, 0.55, 1);
    bloomGeo.translate(0, 0.3, 0);

    const stems = new THREE.InstancedMesh(stemGeo, new THREE.MeshLambertMaterial({ color: 0x5f9a44 }), n);
    const blooms = new THREE.InstancedMesh(bloomGeo, new THREE.MeshLambertMaterial({ color: 0xffffff }), n);
    const colors = PALETTE.blooms.map((h) => new THREE.Color(h));

    spots.forEach(([x, y, z], i) => {
      this._dummy.position.set(x, y, z);
      this._dummy.rotation.set((rand() - 0.5) * 0.25, rand() * Math.PI, (rand() - 0.5) * 0.25);
      this._dummy.scale.setScalar(y === 0 ? 1.3 + rand() * 0.6 : 0.8 + rand() * 0.4);
      this._dummy.updateMatrix();
      stems.setMatrixAt(i, this._dummy.matrix);
      blooms.setMatrixAt(i, this._dummy.matrix);
      blooms.setColorAt(i, colors[Math.floor(rand() * colors.length)]);
    });
    this.scene.add(stems, blooms);
  }

  /** 飄落的花瓣：一組點雲，每幀往下飄、左右擺動，落地後回到上方 */
  buildPetals() {
    const N = 90;
    const pos = new Float32Array(N * 3);
    const rand = mulberry(11);
    for (let i = 0; i < N; i++) {
      pos[i * 3] = (rand() - 0.5) * ARENA.width;
      pos[i * 3 + 1] = rand() * 9;
      pos[i * 3 + 2] = (rand() - 0.5) * ARENA.depth;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({
      color: 0xf7a6c4,
      size: 0.22,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    this.petals = new THREE.Points(geo, mat);
    this.petalPhase = Array.from({ length: N }, () => rand() * Math.PI * 2);
    this.scene.add(this.petals);
  }

  updatePetals(dt) {
    if (!this.petals || dt <= 0) return;
    const a = this.petals.geometry.attributes.position;
    const t = performance.now() / 1000;
    for (let i = 0; i < a.count; i++) {
      let y = a.getY(i) - dt * 0.9;
      const ph = this.petalPhase[i];
      if (y < 0) y += 9;
      a.setY(i, y);
      a.setX(i, a.getX(i) + Math.sin(t * 0.8 + ph) * dt * 0.6);
      a.setZ(i, a.getZ(i) + Math.cos(t * 0.6 + ph) * dt * 0.3);
    }
    a.needsUpdate = true;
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
    const wallMat = new THREE.MeshStandardMaterial({ color: PALETTE.wall, roughness: 0.85 });
    const propMat = new THREE.MeshStandardMaterial({ color: PALETTE.prop, roughness: 0.8 });

    const wallGeos = [];
    const propGeos = [];

    for (const w of WALLS) {
      const height = w.prop ? PROP_HEIGHT : WALL_HEIGHT;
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
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.scene.add(mesh);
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

      // 答題範圍：地上一圈。身體碰到圈就能按「答題」（判定是 interactRadius + 自己的半徑）
      const area = new THREE.Group();
      const disk = new THREE.Mesh(
        new THREE.CircleGeometry(QUIZ.interactRadius, 40),
        new THREE.MeshBasicMaterial({
          color: advanced ? 0xf2b33d : 0x6fb3d9,
          transparent: true,
          opacity: 0.16,
          depthWrite: false,
        }),
      );
      const edge = new THREE.Mesh(
        new THREE.RingGeometry(QUIZ.interactRadius - 0.12, QUIZ.interactRadius, 48),
        new THREE.MeshBasicMaterial({
          color: advanced ? 0xe0961e : 0x3f93c4,
          transparent: true,
          opacity: 0.7,
          depthWrite: false,
        }),
      );
      for (const m of [disk, edge]) {
        m.rotation.x = -Math.PI / 2;
        m.renderOrder = 1;
        area.add(m);
      }
      area.position.set(s.pos[0], 0.04, s.pos[1]);
      this.scene.add(area);
      node.area = { disk: disk.material, edge: edge.material };

      node.root.position.set(s.pos[0], 0, s.pos[1]);
      node.root.traverse((o) => {
        if (o.isMesh) o.castShadow = true;
      });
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
      mesh.castShadow = true; // 球根與蚜蟲都有影子，飛在空中的蚜蟲才看得出高度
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
    const ax = entry.anim?.rx ?? p.x;
    const az = entry.anim?.rz ?? p.z;
    bar.group.position.set(ax, HP_BAR.lift * scale, az);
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

    const { root: model, materials } = cloneWithMaterials(this.models.tulip, ['Petal', 'PetalStreak']);
    if (materials.Petal) materials.Petal.color.setHex(hex);
    if (materials.PetalStreak) materials.PetalStreak.color.setHex(hex);
    let head = null;
    model.traverse((o) => {
      if (o.isMesh && o.name === 'TulipHead_1') head = o;
    });
    const entry = this.wrapPlayer(model, materials.Petal ?? null, materials.PetalStreak ?? null, hex);
    if (head) this.addStreakShell(entry, head);
    return entry;
  }

  /**
   * 角色分兩層：外層 root 管位置、朝向、體型；內層 body 管動畫（彈跳、前傾、旋轉）。
   * 分開之後動畫不會和朝向互相干擾。
   */
  wrapPlayer(model, petal, streak, hex) {
    model.traverse((o) => {
      if (o.isMesh) o.castShadow = true;
    });
    const body = new THREE.Group();
    body.rotation.order = 'YXZ';
    body.add(model);
    const root = new THREE.Group();
    root.add(body);
    this.scene.add(root);
    const whip = this.createWhip(hex);
    root.add(whip.group);
    return { root, body, petal, streak, whip, baseColor: hex, anim: newAnim() };
  }

  /**
   * 碎色條紋外殼：把花瓣的幾何放大一點點，蓋上一層火焰紋。
   * 感染時 uReveal 從 0 長到 1，條紋由花瓣上緣往下蔓延。
   */
  addStreakShell(entry, head) {
    if (!this.streakGeo) {
      this.streakGeo = head.geometry.clone().translate(0, -1.45, 0).scale(1.035, 1.02, 1.035).translate(0, 1.45, 0);
    }
    const mat = new THREE.ShaderMaterial({
      vertexShader: STREAK_VERT,
      fragmentShader: STREAK_FRAG,
      uniforms: {
        uReveal: { value: 0 },
        uOpacity: { value: 1 },
        uTime: { value: 0 },
        uColor: { value: new THREE.Color(0xfff8ec) },
      },
      transparent: true,
      depthWrite: false,
    });
    const shell = new THREE.Mesh(this.streakGeo, mat);
    shell.visible = false;
    shell.renderOrder = 2;
    head.parent.add(shell);
    entry.shell = shell;
  }

  /**
   * 莖鞭：揮擊時從腰部伸出一條長長的莖，末端是一顆同色的花苞，
   * 伸到攻擊範圍的邊緣再甩過去——看得出「打得到多遠」。
   */
  createWhip(hex) {
    if (!this.whipGeo) {
      this.whipGeo = new THREE.CylinderGeometry(1, 1, 1, 6).rotateX(Math.PI / 2).translate(0, 0, 0.5);
      this.whipMat = new THREE.MeshStandardMaterial({ color: 0x4f9a3a, roughness: 0.7 });
      this.budGeo = new THREE.ConeGeometry(0.2, 0.42, 7).rotateX(Math.PI / 2);
    }
    const group = new THREE.Group();
    group.position.y = WHIP.height;
    group.visible = false;
    const segs = [];
    for (let i = 0; i < WHIP.segments; i++) {
      const m = new THREE.Mesh(this.whipGeo, this.whipMat);
      m.castShadow = true;
      group.add(m);
      segs.push(m);
    }
    const bud = new THREE.Mesh(this.budGeo, new THREE.MeshStandardMaterial({ color: hex, roughness: 0.5 }));
    bud.castShadow = true;
    group.add(bud);
    return { group, segs, bud };
  }

  /** 每幀擺好莖鞭的每一節 */
  animateWhip(entry, a, scale) {
    const w = entry.whip;
    if (!w) return;
    const showing = a.attackT > 0 && a.spinT <= 0 && a.fallT <= 0;
    w.group.visible = showing;
    if (!showing) return;
    const u = 1 - a.attackT / ANIM.attack;
    const ease = (t) => {
      const c = Math.min(1, Math.max(0, t));
      return c * c * (3 - 2 * c);
    };
    // 伸出 → 停在最長 → 收回
    const ext = u < 0.28 ? ease(u / 0.28) : u < 0.7 ? 1 : 1 - ease((u - 0.7) / 0.3);
    const length = (Math.max(1, a.reach - 0.3) / scale) * ext;
    const dir = a.swingDir || 1;
    const sweep = (t) => dir * WHIP.sweep * (1 - 2 * ease((t - 0.12) / 0.5));
    const n = w.segs.length;
    const segLen = length / n;
    let x = 0;
    let z = 0.25;
    let ang = 0;
    for (let i = 0; i < n; i++) {
      ang = sweep(u - (WHIP.lag * i) / n);
      const r = 0.075 * (1 - (i / n) * 0.55);
      const m = w.segs[i];
      m.position.set(x, 0, z);
      m.rotation.set(0, ang, 0);
      m.scale.set(r, r, Math.max(0.001, segLen * 1.08));
      x += Math.sin(ang) * segLen;
      z += Math.cos(ang) * segLen;
    }
    w.bud.position.set(x, 0, z);
    w.bud.rotation.set(0, ang, 0);
    w.bud.scale.setScalar(0.6 + 0.6 * ext);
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

    return this.wrapPlayer(root, petalMat, null, hex);
  }

  /**
   * 每幀同步一次狀態到畫面。
   * @param {number} dt 這一幀經過的秒數，特效推進用
   */
  sync(state, selfId, dt = 0) {
    const self = state.players.find((p) => p.id === selfId);
    this.effects.updateAim(state, self);
    this.effects.syncProjectiles(state);
    this.shakeOffset = this.effects.update(dt);

    this.syncPlayers(state, selfId, dt);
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
    this.updatePetals(dt);
    this.syncCamera(state, selfId, dt);
  }

  /**
   * 角色動畫的觸發：模擬核心每個 tick 產生的事件（main.js 每 tick 呼叫一次，
   * 一幀跑多個 tick 時也不會漏掉）。
   */
  onEvents(state, selfId) {
    const anim = (id) => this.playerMeshes.get(id)?.anim;
    for (const e of state.events) {
      switch (e.type) {
        case 'attack': {
          const a = anim(e.playerId);
          if (a) {
            a.attackT = ANIM.attack;
            a.swingDir = -(a.swingDir || 1); // 左右輪流甩
          }
          break;
        }
        case 'shoot': {
          const a = anim(e.playerId);
          if (a) a.shootT = ANIM.shoot;
          break;
        }
        case 'spin': {
          const a = anim(e.playerId);
          if (a) a.spinT = ANIM.spin;
          break;
        }
        case 'hit': {
          const a = anim(e.targetId);
          const atk = state.players.find((p) => p.id === e.attackerId);
          if (a) {
            a.hitT = ANIM.hit;
            // 擊退：往「離開攻擊者」的方向推一下，速度逐漸衰減
            if (atk) {
              const dx = e.x - atk.x;
              const dz = e.z - atk.z;
              const d = Math.hypot(dx, dz) || 1;
              a.kbvx = (dx / d) * KNOCKBACK.speed;
              a.kbvz = (dz / d) * KNOCKBACK.speed;
            }
          }
          // 打擊停頓：只在和自己有關的命中定格，畫面才不會一直卡
          if (e.attackerId === selfId || e.targetId === selfId) {
            const aa = anim(e.attackerId);
            if (a) a.stopT = Math.max(a.stopT, HITSTOP.hit);
            if (aa) aa.stopT = Math.max(aa.stopT, HITSTOP.hit);
          }
          break;
        }
        case 'kill': {
          const a = anim(e.targetId);
          if (a) {
            a.fallT = ANIM.fall;
            a.hitT = ANIM.hit;
          }
          if (e.attackerId === selfId || e.targetId === selfId) {
            const aa = anim(e.attackerId);
            if (a) a.stopT = HITSTOP.ko;
            if (aa) aa.stopT = HITSTOP.ko;
          }
          break;
        }
        case 'infected': {
          const a = anim(e.playerId);
          if (a) a.hitT = ANIM.hit;
          break;
        }
        case 'respawn': {
          const a = anim(e.playerId);
          if (a) {
            a.popT = ANIM.pop;
            a.fallT = 0;
            a.rx = undefined; // 直接跳到重生點，不要從倒下的地方滑過去
          }
          break;
        }
      }
    }
  }

  syncPlayers(state, selfId, dt = 0) {
    const now = performance.now() / 1000;
    // 線上房間有人離開、或單機換成線上時，拿掉已經不在場上的角色
    if (this.playerMeshes.size > state.players.length || this._lastPlayers !== state.players) {
      this._lastPlayers = state.players;
      const live = new Set(state.players.map((p) => p.id));
      for (const [id, entry] of this.playerMeshes) {
        if (live.has(id)) continue;
        this.scene.remove(entry.root);
        this.scene.remove(entry.hp.group);
        // 只釋放這個角色自己的材質；莖、葉等材質是全場共用的
        for (const m of [entry.petal, entry.streak, entry.shell?.material, entry.whip?.bud.material]) m?.dispose?.();
        this.playerMeshes.delete(id);
      }
    }
    for (const p of state.players) {
      let entry = this.playerMeshes.get(p.id);
      if (!entry) {
        entry = this.createPlayerMesh(p);
        entry.hp = this.createHpBar();
        this.playerMeshes.set(p.id, entry);
      }
      const a = entry.anim;
      // 打擊停頓：定格期間動畫時間不往前走
      let adt = dt;
      if (a.stopT > 0) {
        a.stopT = Math.max(0, a.stopT - dt);
        adt = 0;
      }
      for (const k of ['attackT', 'shootT', 'spinT', 'hitT', 'fallT', 'popT']) {
        a[k] = Math.max(0, a[k] - adt);
      }
      // 擊退位移：速度指數衰減，位移再慢慢回到 0（真正位置由模擬決定）
      const kd = Math.exp(-dt * KNOCKBACK.decay);
      a.kbx = (a.kbx + a.kbvx * adt) * Math.exp(-dt * 6);
      a.kbz = (a.kbz + a.kbvz * adt) * Math.exp(-dt * 6);
      a.kbvx *= kd;
      a.kbvz *= kd;
      a.reach = attackReach(p);

      /*
       * 平滑位置：模擬每秒只更新 20 次，畫面 60 fps 直接照抄會一頓一頓的。
       * 用指數追趕把位置補平（約 40 毫秒的延遲，玩起來感覺不到）；
       * 一次跳太遠（重生、傳送）就直接跳過去。
       */
      if (p.alive) {
        if (a.rx === undefined || Math.hypot(p.x - a.rx, p.z - a.rz) > 3) {
          a.rx = p.x;
          a.rz = p.z;
          a.yaw = Math.atan2(p.ax, p.az);
        } else {
          const k = 1 - Math.exp(-dt * 22);
          a.rx += (p.x - a.rx) * k;
          a.rz += (p.z - a.rz) * k;
        }
        // 移動速度（走路動畫用）
        const v = dt > 0 ? Math.hypot(a.rx - a.px, a.rz - a.pz) / dt : 0;
        a.speed += (Math.min(v, 12) - a.speed) * Math.min(1, dt * 10);
        a.px = a.rx;
        a.pz = a.rz;
        // 平滑轉向（走最短的角度）
        const want = Math.atan2(p.ax, p.az);
        let diff = want - a.yaw;
        diff = Math.atan2(Math.sin(diff), Math.cos(diff));
        a.yaw += diff * (1 - Math.exp(-dt * 20));
      }

      this.syncHpBar(entry, p, p.id === selfId);
      const falling = !p.alive && a.fallT > 0;
      entry.root.visible = p.alive || falling;
      if (!entry.root.visible) continue;

      const r = currentRadius(p);
      entry.root.position.set(a.rx + a.kbx, 0, a.rz + a.kbz);
      entry.root.scale.setScalar(r / BASE_RADIUS);
      entry.root.rotation.y = a.yaw;

      this.animateBody(entry, a, now, falling, a.stopT > 0 ? 0 : dt);
      this.animateWhip(entry, a, r / BASE_RADIUS);

      // 斑駁花紋：白、黃品種不顯症狀（隱性帶原），所以這裡會是 false
      const sick = showsSymptoms(state, p);
      // 條紋由花瓣上緣往下長出來（約 0.6 秒），痊癒時慢慢退掉
      a.sick += ((sick ? 1 : 0) - a.sick) * (1 - Math.exp(-dt * (sick ? 4 : 2)));
      if (entry.shell) {
        entry.shell.visible = a.sick > 0.02;
        const u = entry.shell.material.uniforms;
        u.uReveal.value = a.sick;
        u.uTime.value = now;
      }
      // 所有感染者頭上冒出綠色的病毒顆粒——包括不顯症狀的白、黃品種（隱性帶原）
      if (p.alive && isInfected(state, p) && Math.random() < dt * 6) {
        const ang = Math.random() * Math.PI * 2;
        this.effects.sparks.emit({
          x: a.rx + Math.cos(ang) * r * 0.8,
          y: 1.9 * (r / BASE_RADIUS),
          z: a.rz + Math.sin(ang) * r * 0.8,
          vy: 1.2,
          color: sick ? 0x6cc04a : 0xa8d86a,
          size: 0.26,
          ttl: 0.7,
          drag: 1,
        });
      }
      if (entry.streak) {
        entry.streak.color.setHex(sick ? STREAK_COLOR : entry.baseColor);
      } else if (entry.petal) {
        // 暫代版沒有分條紋材質，整朵換色
        entry.petal.color.setHex(sick ? STREAK_COLOR : entry.baseColor);
      }

      // 被打：花瓣閃紅
      // 被打：先閃白（最清楚的命中訊號），再轉紅淡出
      const flash = a.hitT / ANIM.hit;
      for (const mat of [entry.petal, entry.streak]) {
        if (!mat || !mat.emissive) continue;
        mat.emissive.setHex(flash > 0.6 ? 0xffffff : 0xff3b3b);
        mat.emissiveIntensity = flash > 0.6 ? 1.1 : flash * 0.85;
      }

      // 答題中與無敵狀態：花朵半透明；倒下的最後一段淡出
      const shielded = !!p.quiz || state.tick < p.invulnUntil;
      const fade = falling ? Math.min(1, (a.fallT / ANIM.fall) * 2.5) : 1;
      for (const mat of [entry.petal, entry.streak]) {
        if (!mat) continue;
        const op = (shielded ? 0.45 : 1) * fade;
        mat.transparent = op < 1;
        mat.opacity = op;
      }
      if (entry.shell) entry.shell.material.uniforms.uOpacity.value = (shielded ? 0.45 : 1) * fade;
    }
  }

  /** 內層 body 的動畫：走路彈跳、揮擊前傾、旋風、被打壓扁、倒下、重生彈出 */
  animateBody(entry, a, now, falling, dt) {
    const body = entry.body;
    const moving = a.speed > 0.6;
    if (moving) a.phase += dt * (7 + a.speed * 1.2);

    let y = 0;
    let lean = 0;
    let sway = 0;
    let spin = 0;
    let sx = 1;
    let sy = 1;

    if (moving) {
      // 走路：一蹦一蹦，左右搖擺，身體微微前傾
      y = Math.abs(Math.sin(a.phase)) * 0.16;
      sway = Math.sin(a.phase) * 0.1;
      lean = 0.12 * Math.min(1, a.speed / 7);
    } else {
      // 站著：慢慢呼吸
      sy = 1 + Math.sin(now * 2.4 + a.seed) * 0.025;
    }

    // 揮擊：先往一側扭身蓄力，再甩過另一側，最後回正（左右輪流），身體跟著前傾
    if (a.attackT > 0) {
      const u = 1 - a.attackT / ANIM.attack;
      const ease = (t) => t * t * (3 - 2 * t);
      let twist;
      if (u < 0.25) twist = -0.5 * ease(u / 0.25); // 蓄力
      else if (u < 0.6) twist = -0.5 + 1.6 * ease((u - 0.25) / 0.35); // 甩過去
      else twist = 1.1 * (1 - ease((u - 0.6) / 0.4)); // 回正
      const dir = a.swingDir || 1;
      spin += dir * twist;
      lean += Math.sin(u * Math.PI) * 0.35;
      sway += dir * Math.sin(u * Math.PI) * 0.15;
    }
    // 花粉：先往上伸長、身體後仰蓄力，再往前一縮把花粉「噗」出去
    if (a.shootT > 0) {
      const u = 1 - a.shootT / ANIM.shoot;
      if (u < 0.45) {
        const k = u / 0.45;
        sy *= 1 + 0.22 * k;
        sx *= 1 - 0.1 * k;
        lean -= 0.3 * k;
      } else {
        const k = (u - 0.45) / 0.55;
        const snap = Math.sin(k * Math.PI);
        sy *= 1 + 0.22 * (1 - k) - 0.12 * snap;
        sx *= 1 - 0.1 * (1 - k) + 0.16 * snap;
        lean += -0.3 * (1 - k) + 0.35 * snap;
      }
    }
    // 旋風：跳起來轉兩圈，花瓣張開（變扁變寬），落地時壓一下
    if (a.spinT > 0) {
      const u = 1 - a.spinT / ANIM.spin;
      spin = (1 - Math.pow(1 - u, 2.2)) * Math.PI * 4;
      y += Math.sin(Math.min(1, u / 0.85) * Math.PI) * 0.45;
      const flare = Math.sin(u * Math.PI);
      sx *= 1 + 0.28 * flare;
      sy *= 1 - 0.14 * flare;
      lean = 0;
      sway = 0;
    }
    // 被打：壓扁再彈回，往後仰
    if (a.hitT > 0) {
      const h = a.hitT / ANIM.hit;
      sy *= 1 - 0.16 * h;
      sx *= 1 + 0.1 * h;
      lean -= 0.22 * h;
    }
    // 被擊倒：往後倒，最後縮小
    let s = 1;
    if (falling) {
      const u = 1 - a.fallT / ANIM.fall;
      const tip = Math.min(1, u / 0.45);
      lean = -(1 - (1 - tip) * (1 - tip)) * 1.45;
      sway = 0;
      spin = 0;
      y = 0;
      if (u > 0.6) s = 1 - (u - 0.6) / 0.4;
    }
    // 重生：從地上彈出來（略微超過再回到原大小）
    if (a.popT > 0) {
      const u = 1 - a.popT / ANIM.pop;
      const c = 1.7;
      s *= 1 + (c + 1) * Math.pow(u - 1, 3) + c * Math.pow(u - 1, 2);
    }

    body.position.y = y;
    body.rotation.set(lean, spin, sway);
    body.scale.set(sx * s, sy * s, sx * s);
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
      if (node.area) {
        // 能答題時圈圈亮起並輕輕脈動；冷卻或有人在答時變淡
        const pulse = 0.5 + 0.5 * Math.sin(state.tick * 0.15);
        node.area.disk.opacity = ready ? 0.14 + pulse * 0.1 : 0.05;
        node.area.edge.opacity = ready ? 0.65 + pulse * 0.3 : 0.2;
      }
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
  syncCamera(state, selfId, dt = 0) {
    const self = state.players.find((p) => p.id === selfId);
    if (!self) return;

    // 長大後視野跟著放寬一點，否則大角色會塞滿畫面
    const r = currentRadius(self);
    if (Math.abs(r - (this.framedRadius ?? 0)) > 0.02) this.updateCameraFraming(r);

    // 往面向的方向多看一點：前方的對手比背後的重要
    const ahead = self.alive ? CAMERA.lookAhead : 0;
    const wantX = clampToArena(self.x + self.ax * ahead, ARENA.halfWidth, this.viewHalfW);
    const wantZ = clampToArena(self.z + self.az * ahead, ARENA.halfDepth, this.viewHalfD);

    // 平滑跟隨：轉身時畫面不會猛跳；重生等大幅移動直接跳過去
    if (!this.camTarget || Math.hypot(wantX - this.camTarget.x, wantZ - this.camTarget.z) > 8) {
      this.camTarget = { x: wantX, z: wantZ };
    } else {
      const k = 1 - Math.exp(-dt * CAMERA.followRate);
      this.camTarget.x += (wantX - this.camTarget.x) * k;
      this.camTarget.z += (wantZ - this.camTarget.z) * k;
    }
    // 不論場地夾制或跟隨延遲，自己的角色一定留在畫面的安全範圍內
    this.keepSelfOnScreen(self, r);

    // 命中與被打時鏡頭會小幅晃動，讓打擊有重量
    const sx = this.camTarget.x + this.shakeOffset.x;
    const sz = this.camTarget.z + this.shakeOffset.z;

    this.camera.position.set(sx, this.camHeight, sz + this.camBack);
    this.camera.lookAt(sx, 1.0, sz);

    // 陰影範圍跟著鏡頭走；對齊到陰影貼圖的像素格，移動時陰影邊緣才不會閃爍
    const texel = (SHADOW.half * 2) / this.keyLight.shadow.mapSize.x;
    const lx = Math.round(this.camTarget.x / texel) * texel;
    const lz = Math.round(this.camTarget.z / texel) * texel;
    this.keyLight.position.set(lx + 18, 34, lz + 12);
    this.keyLight.target.position.set(lx, 0, lz);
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

    /*
     * 俯視鏡頭的畫面不是上下對稱的：畫面中心往下（靠近鏡頭）只看得到一小段地面，
     * 往上（遠處）看得很遠。先前夾制鏡頭時當成對稱的，角色走到場地南邊時，
     * 鏡頭停在邊界，角色就被推出畫面下緣。這裡算出往下實際看得到多遠，
     * syncCamera 用它保證自己的角色一定留在畫面裡。
     */
    const centerDep = Math.atan2(this.camHeight - 1.0, this.camBack);
    const fovHalf = THREE.MathUtils.degToRad(CAMERA.fov) / 2;
    const bottomDep = Math.min(Math.PI / 2 - 0.01, centerDep + fovHalf);
    this.nearGround = this.camBack - this.camHeight / Math.tan(bottomDep);
  }

  /**
   * 自己的角色永遠要看得到，而且不能被 HUD 蓋住。
   *
   * 先前用固定比例的安全框，但 HUD 的大小會變（排名、被動技能清單、聊天訊息、
   * 手機的攻擊鍵），角色走到右上角就會躲在排名後面（第十二輪回饋）。
   * 現在直接讀 HUD 元素在螢幕上的實際位置：角色的外框（腳到名字標籤）和哪個
   * 面板重疊，就把鏡頭往「最短能讓開」的方向挪；同時不准超出螢幕邊緣。
   * 跑幾次就收斂。
   */
  keepSelfOnScreen(self, r) {
    const a = this.playerMeshes.get(self.id)?.anim;
    const px = a?.rx ?? self.x;
    const pz = a?.rz ?? self.z;
    const cam = this.camera;
    const W = this.canvas.clientWidth || 1;
    const H = this.canvas.clientHeight || 1;
    const vHalf = Math.tan(THREE.MathUtils.degToRad(CAMERA.fov) / 2);
    const hHalf = vHalf * cam.aspect;
    const sinTilt = Math.sin(THREE.MathUtils.degToRad(CAMERA.tiltDeg));
    const scale = r / BASE_RADIUS;
    const labelY = HP_BAR.lift * scale + 0.5;
    const obstacles = this.hudObstacles();
    const M = 6; // 離螢幕邊緣至少幾像素
    this._kp ??= new THREE.Vector3();
    this._kf ??= new THREE.Vector3();
    const toPx = (v) => ({ x: ((v.x + 1) / 2) * W, y: ((1 - v.y) / 2) * H });

    for (let i = 0; i < 5; i++) {
      cam.position.set(this.camTarget.x, this.camHeight, this.camTarget.z + this.camBack);
      cam.lookAt(this.camTarget.x, 1.0, this.camTarget.z);
      cam.updateMatrixWorld();
      cam.getWorldDirection(this._kf);
      const depth = this._kp.set(px, 0, pz).sub(cam.position).dot(this._kf);
      const feet = toPx(this._kp.set(px, 0.05, pz).project(cam));
      const side = toPx(this._kp.set(px + r * 1.1, 0.05, pz).project(cam));
      // 頭頂再往上：血條與名字標籤（約 30 像素高）也要露出來
      const top = toPx(this._kp.set(px, labelY, pz).project(cam));
      // 靠近螢幕左右邊時透視會讓頭頂往外歪，外框要同時包住腳和頭頂
      const half = Math.max(22, side.x - feet.x);
      const box = {
        l: Math.min(feet.x, top.x) - half,
        r: Math.max(feet.x, top.x) + half,
        t: top.y - 30,
        b: feet.y + Math.max(12, half * 0.5), // 腳下的光圈也要露出來
      };

      // dx > 0：角色要往右移；dy > 0：角色要往下移（螢幕座標）
      // 先處理螢幕邊緣（多推 1 像素，避免每次只推一點點、永遠收斂不完），
      // 再用推過之後的外框檢查 HUD 面板，兩者同一輪算完
      let dx = 0;
      let dy = 0;
      if (box.r - box.l < W - 2 * M) {
        if (box.l < M) dx = M + 1 - box.l;
        else if (box.r > W - M) dx = W - M - 1 - box.r;
      }
      if (box.b - box.t < H - 2 * M) {
        if (box.t < M) dy = M + 1 - box.t;
        else if (box.b > H - M) dy = H - M - 1 - box.b;
      }
      box.l += dx;
      box.r += dx;
      box.t += dy;
      box.b += dy;

      /*
       * 找「挪最少就不被任何面板蓋住」的位置。
       * 一次只躲一個面板會在相鄰的按鈕之間跳來跳去（躲開答題又撞上花粉），
       * 所以把每個面板四個邊能對齊的位移組合起來全部試一次：
       * 先比剩下的重疊面積，再比挪動的距離。
       */
      const overlap = (bx) => {
        let sum = 0;
        for (const o of obstacles) {
          const w = Math.min(bx.r, o.r) - Math.max(bx.l, o.l);
          const h = Math.min(bx.b, o.b) - Math.max(bx.t, o.t);
          if (w > 0 && h > 0) sum += w * h;
        }
        return sum;
      };
      if (overlap(box) > 0) {
        const xs = [0];
        const ys = [0];
        for (const o of obstacles) {
          xs.push(o.l - box.r - 1, o.r - box.l + 1);
          ys.push(o.t - box.b - 1, o.b - box.t + 1);
        }
        let best = null;
        for (const cx of xs) {
          if (box.l + cx < M || box.r + cx > W - M) continue;
          for (const cy of ys) {
            if (box.t + cy < M || box.b + cy > H - M) continue;
            const moved = { l: box.l + cx, r: box.r + cx, t: box.t + cy, b: box.b + cy };
            const score = overlap(moved) * 1000 + Math.hypot(cx, cy);
            if (!best || score < best.score) best = { score, cx, cy };
          }
        }
        if (best) {
          dx += best.cx;
          dy += best.cy;
        }
      }
      if (!dx && !dy) break;
      // 角色往右移 = 鏡頭往左移；角色往下移 = 鏡頭往北（-z）移
      this.camTarget.x -= ((2 * dx) / W) * depth * hHalf;
      this.camTarget.z -= ((2 * dy) / H) * depth * vHalf / sinTilt;
    }
  }

  /**
   * 會蓋住畫面的 HUD 面板在 canvas 上的位置（像素）。
   * getBoundingClientRect 會逼瀏覽器排版，所以每 0.25 秒才重新量一次。
   */
  hudObstacles() {
    const now = performance.now();
    if (this._obs && now - this._obsAt < 250) return this._obs;
    this._obsAt = now;
    const c = this.canvas.getBoundingClientRect();
    const PAD = 6;
    this._obs = [];
    for (const sel of HUD_OBSTACLES) {
      for (const el of document.querySelectorAll(sel)) {
        const b = el.getBoundingClientRect();
        if (b.width < 2 || b.height < 2) continue; // 隱藏中
        this._obs.push({
          l: b.left - c.left - PAD,
          r: b.right - c.left + PAD,
          t: b.top - c.top - PAD,
          b: b.bottom - c.top + PAD,
        });
      }
    }
    return this._obs;
  }

  /**
   * 某個角色頭頂在畫面上的位置（CSS 像素），給 HUD 標示第一名用。
   * 用畫面上補間過的位置，標籤才不會一頓一頓。
   */
  playerScreenPos(p) {
    const a = this.playerMeshes.get(p.id)?.anim;
    const x = a?.rx ?? p.x;
    const z = a?.rz ?? p.z;
    const lift = HP_BAR.lift * (currentRadius(p) / BASE_RADIUS) + 0.5;
    this._proj ??= new THREE.Vector3();
    const v = this._proj.set(x, lift, z).project(this.camera);
    return {
      x: ((v.x + 1) / 2) * this.canvas.clientWidth,
      y: ((1 - v.y) / 2) * this.canvas.clientHeight,
      behind: v.z > 1,
    };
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
    this.adaptQuality();
    this.renderer.render(this.scene, this.camera);
  }

  /**
   * 自動調整畫質：每 2 秒量一次幀率。
   *  - 低於 45 fps：解析度每次降 0.25（最低 1×）；已經是 1× 還是卡，陰影貼圖減半。
   *  - 連續 6 秒都很順（> 57 fps）：解析度升回去，最高到原本的上限。
   * 分頁在背景時 requestAnimationFrame 會暫停，那段不算。
   */
  adaptQuality() {
    const now = performance.now();
    if (this._qStart === undefined) {
      this._qStart = now;
      this._qFrames = 0;
      this._qGood = 0;
      return;
    }
    this._qFrames++;
    const span = now - this._qStart;
    if (span < 2000) return;
    const fps = (this._qFrames * 1000) / span;
    this._qStart = now;
    this._qFrames = 0;
    if (span > 4000 || document.hidden) return;

    const cur = this.renderer.getPixelRatio();
    if (fps < 45) {
      this._qGood = 0;
      if (cur > 1.01) {
        this.renderer.setPixelRatio(Math.max(1, cur - 0.25));
        this.resize();
      } else if (this.keyLight.shadow.mapSize.x > 512) {
        this.keyLight.shadow.mapSize.set(512, 512);
        this.keyLight.shadow.map?.dispose();
        this.keyLight.shadow.map = null;
      }
    } else if (fps > 57 && cur < this.maxPixelRatio - 0.01) {
      if (++this._qGood >= 3) {
        this._qGood = 0;
        this.renderer.setPixelRatio(Math.min(this.maxPixelRatio, cur + 0.25));
        this.resize();
      }
    } else {
      this._qGood = 0;
    }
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

/** 裝飾用的小亂數，固定種子，讓每次花朵的位置都一樣 */
function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 每個角色自己的動畫狀態 */
function newAnim() {
  return {
    rx: undefined,
    rz: undefined,
    px: 0,
    pz: 0,
    yaw: 0,
    speed: 0,
    phase: 0,
    seed: Math.random() * 6.28,
    attackT: 0,
    shootT: 0,
    spinT: 0,
    hitT: 0,
    fallT: 0,
    popT: 0,
    stopT: 0,
    kbx: 0,
    kbz: 0,
    kbvx: 0,
    kbvz: 0,
    reach: 3,
    sick: 0,
  };
}
