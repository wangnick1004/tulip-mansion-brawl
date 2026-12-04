/**
 * 模擬核心的所有可調參數。
 *
 * 每個參數都標了證據等級，對應 TBV_文獻回顧與研究框架.md 第 1 節：
 *   A = TBV 專屬證據 / B = potyvirus 屬類推 / C = 模型推論 / D = 僅為遊戲平衡
 *
 * 絕大多數戰鬥數值是 D（遊戲平衡），這很正常——它們不該被當成科學主張。
 * 只有少數幾個設計上刻意對應文獻的地方標了 A 或 B，並註明理由。
 */

/** 模擬頻率：每秒 20 次。固定步長讓結果可重現。 */
export const TICK_RATE = 20;
export const DT = 1 / TICK_RATE;

/** 一局 8 分鐘 */
export const MATCH_SECONDS = 480;
export const MATCH_TICKS = MATCH_SECONDS * TICK_RATE;

/**
 * 防止「最強的太強」[D]
 *
 * 實機回饋：移除時間限制、隨時可以加入，但不要讓最強的人一路強下去。
 * 沒有時間限制時，滾雪球會讓第一名永遠甩不掉，新加入的人毫無機會，所以：
 *  - 凋謝：球根超過 wiltAbove 之後，每 wiltEveryTicks 掉一顆在腳邊（別人撿得到）。
 *    越大越重、越慢，又會一直漏球根，自然停在某個高度。
 *  - 懸賞：第一名（至少 bountyMinBulbs 顆）頭上有皇冠，擊倒他的人直接拿到他身上
 *    bountyBonusRatio 的球根，大家有理由一起圍攻第一名。
 *
 * 平衡測試（40 局，scripts/bench.js 的方法）：
 *  - 沒有任何追趕機制：名次差 1.75，第一名領先第二名 18.4 顆
 *  - 凋謝 50 + 懸賞 10%：名次差 1.76，領先縮到 9.4 顆 ← 採用
 *  - 懸賞再加「第一名多受 20% 傷害」：名次差掉到 0.68——只打架的電腦一直撿便宜，
 *    答題反而吃虧，違背教學目標，所以不採用（bountyDamageTakenMult 保留為 1）。
 */
export const CATCHUP = {
  wiltAbove: 50,
  wiltEveryTicks: 2 * TICK_RATE,
  bountyMinBulbs: 40,
  bountyDamageTakenMult: 1,
  bountyBonusRatio: 0.1,
};

/** 無盡模式下答錯紀錄最多留幾筆，避免記憶體一直長 */
export const MAX_MISTAKES = 200;

/** 房間固定 8 名角色，真人不足由電腦補滿 */
export const ROOM_SIZE = 8;

/**
 * 「快倒下」的血量比例。
 *
 * 血條在這個比例以下轉紅，「拔除」卡也在這個比例以下傷害加倍——
 * 兩者共用同一個數字，卡片說明才能寫成「對血條變紅的對手」，玩家一看就懂。
 */
export const LOW_HP_RATIO = 0.3;

export const PLAYER = {
  /** 基礎血量上限 [D] */
  baseMaxHp: 100,
  /** 每顆球根增加的血量上限 [D] */
  hpPerBulb: 2,
  /** 血量上限的硬上限，避免無限膨脹 [D] */
  maxHpCap: 220,

  /** 基礎移動速度（單位／秒）[D] */
  baseSpeed: 7.0,
  /**
   * 速度隨球根遞減的係數 [D]
   * 設計意圖：讓體型小的角色仍有機會反擊（.io 類型的平衡慣例）。
   */
  speedPenaltyPerBulb: 0.012,
  /** 速度下限，不會慢到不能玩 [D] */
  minSpeed: 3.6,

  /** 碰撞半徑的基礎值 [D] */
  baseRadius: 0.55,
  /** 每顆球根增加的半徑 [D] */
  radiusPerBulb: 0.012,
  maxRadius: 1.6,

  /** 近戰攻擊 */
  attackDamage: 18, // [D]
  /*
   * 實機回饋「加大攻擊範圍，不要玩起來那麼難受」：
   * 射程 1.9 → 2.8、扇形 ±66° → ±78°。所有角色一起變大，規則仍然一致；
   * 打架變容易會稀釋答題的優勢，所以答題獎勵同步提高（見 QUIZ.bulbReward）。
   */
  attackRange: 2.8, // [D]
  attackArcCos: 0.2, // 攻擊扇形的 cos 閾值，約 ±78 度 [D]
  attackCooldownTicks: 9, // 0.45 秒 [D]

  /**
   * 攻擊輔助瞄準 [D]
   *
   * 實機回饋：「攻擊難以瞄準」。手機上面向跟著移動方向，想打背後的人得先轉身，
   * 對手一閃就落空。所以揮擊時，若面向的扇形裡沒有人、但身邊射程內有人，
   * 就自動轉向最近的那位。扇形仍然有意義：一次可以掃到扇形內的多個對手。
   */
  aimAssist: true,

  /** 被擊倒後重生等待 3 秒 */
  respawnTicks: 3 * TICK_RATE,
  /** 重生後的無敵保護 1.5 秒 [D] */
  spawnProtectTicks: Math.round(1.5 * TICK_RATE),

  /**
   * 擊倒時掉落身上球根的比例 [D]
   * 實機回饋：死掉懲罰太重，改成只掉三分之一（原本一半）。
   */
  bulbDropRatio: 1 / 3,
};

/**
 * 三種攻擊方式。所有角色一開始就會，不是卡片——
 * 「技能與武器只能靠答題取得」這條規則指的是卡片帶來的強化。
 *
 *  - 揮擊（PLAYER.attack*）：近身扇形，冷卻短，主要輸出。
 *  - 花瓣旋風（SPIN）：打身邊一整圈，傷害高、冷卻長，被包圍時用。
 *  - 花粉彈（POLLEN）：遠距離小傷害，會被牆擋住，追擊逃跑的對手用。
 */
export const SPIN = {
  damage: 26, // [D]
  /** 比揮擊多打多遠 [D] */
  reachBonus: 0.6,
  cooldownTicks: 4 * TICK_RATE, // [D]
};

export const POLLEN = {
  damage: 9, // [D]
  /** 飛行速度（單位／秒）[D] */
  speed: 15,
  /** 射程 [D] */
  range: 10,
  /** 彈體半徑 [D] */
  radius: 0.25,
  cooldownTicks: 18, // 0.9 秒 [D]
  /** 自動瞄準時，偏離面向的對手要「看起來遠」多少倍才不優先 [D] */
  offAxisPenalty: 1.8,
};

export const BULB = {
  /** 地圖上同時存在的球根上限 [D] */
  maxOnGround: 60,
  /** 自動生成間隔（tick）[D] */
  spawnIntervalTicks: 25,
  /** 每次生成幾顆 [D] */
  spawnBatch: 2,
  /** 拾取半徑 [D] */
  pickupRadius: 1.0,
  /** 掉落時散開的距離 [D] */
  scatterRadius: 1.8,
  /** 掉落後多久才能被拾取（避免瞬間被擊殺者撿回）[D] */
  pickupDelayTicks: 10,
};

export const QUIZ = {
  /** 問答台數量 */
  stationCount: 4,
  /**
   * 站上問答台的互動半徑 [D]
   * 實機回饋「答題區加大兩倍」：1.6 → 3.2。地上畫了一圈，圈內就能按答題。
   */
  interactRadius: 3.2,
  /** 答題時限 15 秒 */
  answerTicks: 15 * TICK_RATE,
  /** 答錯後該問答台對該玩家的冷卻 20 秒 */
  wrongCooldownTicks: 20 * TICK_RATE,
  /** 答對後的冷卻，避免卡在同一台刷卡 [D] */
  correctCooldownTicks: 6 * TICK_RATE,
  /** 答對後可從幾張卡中選一張 */
  cardChoices: 3,
  /**
   * 答對直接獲得的球根數 [D]
   *
   * 為什麼需要這個：分數是以球根數計算，而站在問答台答題不能撿球根。
   * 第一次平衡測試（scripts/bench.js）顯示，如果答對只給卡片，
   * 會答題的電腦球根反而比只打架的少，答題就變成一種懲罰。
   * 直接給球根，才能讓「認真答題的人明顯勝出」這個教學目標成立。
   */
  bulbReward: { basic: 10, advanced: 18 },
  /**
   * 選卡的時限：一分鐘。null 表示不限時。
   *
   * 實機回饋先是「十秒太短」，之後定為「一分鐘，不要壓迫玩家」。
   * 一分鐘足夠讀完效果與知識點；仍保留上限，是為了第二版線上多人時
   * 不會有人一直佔住問答台。時間到自動拿第一張。
   * 選卡期間玩家不會被攻擊，但比賽時間照走。
   */
  pickTicks: 60 * TICK_RATE,
};

/**
 * 電腦玩家依難度設定的答對機率。
 * [D] 這是教學設計上的選擇，不是科學數據：目的是讓「認真答題的真人」
 * 能明顯勝過只打架的對手，同時電腦不會強到讓玩家沒有成就感。
 */
export const BOT = {
  correctChance: { basic: 0.5, advanced: 0.65 },
  /** 多久重新評估一次目標（tick）[D] */
  retargetTicks: 20,
  /** 血量低於這個比例就逃跑 [D] */
  fleeHpRatio: 0.3,
  /** 追擊的最大距離，超過就改去撿球根 [D] */
  chaseRange: 18,
  /** 每隔多久想去問答台一次（tick）[D] */
  quizUrgeTicks: 12 * TICK_RATE,
  /** 答題的思考時間，模擬真人閱讀 [D] */
  thinkTicksMin: 2 * TICK_RATE,
  thinkTicksMax: 8 * TICK_RATE,
};

/**
 * 感染機制 [A/B]
 *
 * 對應知識點：白、黃品種感染後常不顯症狀，成為隱藏傳染源 [R2]（A 級）；
 * 非持續性傳播的攜帶期極短 [P6]（B 級，potyvirus 屬通則）。
 *
 * 遊戲化處理：豪宅裡會有蚜蟲 NPC 亂飛。被蚜蟲碰到就感染，感染狀態下
 * 攻擊力略降，且花瓣出現斑駁花紋。白、黃花色的角色不顯花紋（但照樣減益），
 * 讓玩家親身體會「看不出來的帶原者」。
 *
 * 注意：攜帶期的 tick 數是示意值 [D]，不是文獻中的秒數。
 */
export const INFECTION = {
  enabled: true,
  /** 蚜蟲數量 [D] */
  aphidCount: 6,
  /** 蚜蟲飛行速度 [D] */
  aphidSpeed: 4.5,
  /** 蚜蟲改變方向的間隔 [D] */
  aphidTurnTicks: 30,
  /** 蚜蟲碰到角色的半徑 [D] */
  aphidTouchRadius: 0.9,
  /**
   * 蚜蟲的攜帶期（tick）[D，機制對應 B 級]
   * 超過這個時間，蚜蟲身上的病毒就失效——這是「非持續性」的遊戲化表現。
   */
  aphidViruliferousTicks: 5 * TICK_RATE,
  /** 感染持續時間 [D] */
  infectedTicks: 20 * TICK_RATE,
  /** 感染狀態的攻擊力倍率 [D] */
  infectedDamageMult: 0.8,
  /** 不顯症狀的花色（對應隱性帶原）[A] */
  asymptomaticColors: ['white', 'yellow'],
};

/** 八種花色，白與黃是不顯症狀的品種 */
export const TULIP_COLORS = [
  'red',
  'white',
  'yellow',
  'purple',
  'pink',
  'orange',
  'crimson',
  'magenta',
];
