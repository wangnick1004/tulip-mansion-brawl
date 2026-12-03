/**
 * 載入 Blender 匯出的 .glb，並把它整理成畫面層好用的形狀。
 *
 * 資產由 blender/build_assets.py 產生，npm run assets 會重跑整條管線。
 *
 * 目前沒有掛 MeshoptDecoder：實測四個資產壓縮只省 7 KB，
 * 而解碼器本身約 27 KB，淨結果是變大。等資產長大再打開
 * （見 blender/optimize.sh 的說明）。
 */

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const MODEL_FILES = {
  tulip: 'models/tulip.glb',
  bulb: 'models/bulb.glb',
  station: 'models/station.glb',
  aphid: 'models/aphid.glb',
};

/**
 * 載入全部模型。
 * 任何一個失敗都不會讓遊戲掛掉——回傳的物件裡該項會是 null，
 * scene.js 會改用方塊暫代版，遊戲照常可以玩。
 *
 * @returns {Promise<Record<string, THREE.Group|null>>}
 */
export async function loadModels(baseUrl = import.meta.env?.BASE_URL ?? './') {
  const loader = new GLTFLoader();
  const out = {};

  await Promise.all(
    Object.entries(MODEL_FILES).map(async ([key, file]) => {
      try {
        const gltf = await loader.loadAsync(baseUrl + file);
        out[key] = prepare(gltf.scene);
      } catch (err) {
        console.warn(`[資產] ${file} 載入失敗，改用暫代方塊：`, err.message);
        out[key] = null;
      }
    }),
  );

  return out;
}

/** 把載入的場景整理乾淨：套用變換、關掉多餘的更新 */
function prepare(root) {
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = false;
      o.receiveShadow = false;
      o.frustumCulled = true;
    }
  });
  return root;
}

/**
 * 把一個模型拆成「每種材質一組合併後的幾何」。
 *
 * 用途是 InstancedMesh：地上可能同時有幾十顆球根，
 * 一種材質畫一次就好，不要每顆球根都當成獨立物件。
 *
 * 一個模型用到 N 種材質就會得到 N 組，也就是 N 次 draw call。
 * 球根是 2 種（球身、乾皮），蚜蟲是 2 種（身體、口針與腹管）。
 *
 * @param {THREE.Object3D} model
 * @returns {Array<{geometry: THREE.BufferGeometry, material: THREE.Material}>}
 */
export function splitByMaterial(model) {
  /** @type {Map<THREE.Material, THREE.BufferGeometry[]>} */
  const groups = new Map();

  model.updateMatrixWorld(true);

  model.traverse((o) => {
    if (!o.isMesh) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    // 匯出後每個 primitive 只有一種材質，所以這裡實際上只會有一個
    for (const mat of mats) {
      const geo = normalizeForMerge(o.geometry);
      // 把模型階層裡的位移旋轉烤進頂點，合併後位置才正確
      geo.applyMatrix4(o.matrixWorld);
      if (!groups.has(mat)) groups.set(mat, []);
      groups.get(mat).push(geo);
    }
  });

  const out = [];
  for (const [material, geos] of groups) {
    const merged = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
    if (!merged) continue;
    out.push({ geometry: merged, material });
  }
  return out;
}

/**
 * 把幾何整理成可以安全合併的形狀。
 *
 * mergeGeometries 要求所有來源的屬性組成與型別完全一致，否則會失敗。
 * GLTFLoader 載進來的各個 primitive 不保證一致（索引的有無、屬性的
 * gpuType 都可能不同），所以這裡一律重建成同一種格式：
 * 無索引、只留 position 與 normal、都是標準的 Float32 屬性。
 *
 * 模型都很小（全部加起來三萬多個三角形以下），轉成無索引的代價可以忽略。
 */
function normalizeForMerge(source) {
  const geo = (source.index ? source.toNonIndexed() : source.clone());

  const out = new THREE.BufferGeometry();
  out.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(Array.from(geo.attributes.position.array), 3),
  );

  if (geo.attributes.normal) {
    out.setAttribute(
      'normal',
      new THREE.Float32BufferAttribute(Array.from(geo.attributes.normal.array), 3),
    );
  } else {
    out.computeVertexNormals();
  }

  return out;
}

/**
 * 複製一個模型，並把指定名稱的材質也複製一份。
 *
 * 需要這個是因為每個玩家的花色不同：材質預設是共用的，
 * 直接改顏色會讓全場的鬱金香一起變色。
 *
 * @param {THREE.Object3D} model
 * @param {string[]} uniqueMaterialNames 要獨立一份的材質名稱
 * @returns {{root: THREE.Object3D, materials: Record<string, THREE.Material>}}
 */
export function cloneWithMaterials(model, uniqueMaterialNames = []) {
  const root = model.clone(true);
  const materials = {};
  const want = new Set(uniqueMaterialNames);

  root.traverse((o) => {
    if (!o.isMesh) return;

    const swap = (mat) => {
      if (!want.has(mat.name)) return mat;
      // 同名材質在不同 primitive 上要指到同一份複本
      if (!materials[mat.name]) materials[mat.name] = mat.clone();
      return materials[mat.name];
    };

    o.material = Array.isArray(o.material) ? o.material.map(swap) : swap(o.material);
  });

  return { root, materials };
}
