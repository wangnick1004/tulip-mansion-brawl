/**
 * 把模擬核心、電腦玩家與指令來源綁在一起的薄層。
 *
 * 可以完全不渲染畫面執行（研究模式與自動測試就是這樣用），
 * 也可以由畫面每幀呼叫 advance() 推進。
 */

import { createState, step, emptyCommand, leaderboard, replacePlayer } from './simulation.js';
import { botCommand } from './bot.js';
import { ROOM_SIZE, MATCH_TICKS } from './constants.js';

export class Match {
  /**
   * @param {object} cfg
   * @param {number} cfg.seed
   * @param {Array<object>} cfg.questions
   * @param {Array<{id: string, name: string}>} [cfg.humans] 真人玩家，其餘由電腦補滿
   * @param {number} [cfg.roomSize]
   * @param {boolean} [cfg.endless] 無盡模式（沒有時間限制）
   */
  constructor({ seed = 1, questions = [], humans = [], roomSize = ROOM_SIZE, endless = false }) {
    const participants = humans.map((h) => ({ ...h, isBot: false }));
    let n = 1;
    while (participants.length < roomSize) {
      participants.push({ id: `bot${n}`, name: `電腦 ${n}`, isBot: true });
      n++;
    }

    this.nextBotNo = n;
    this.state = createState({ seed, participants, questions, endless });
    /** 真人這一幀的指令，由輸入層寫入 */
    this.humanCommands = new Map();
    for (const h of humans) this.humanCommands.set(h.id, emptyCommand());
  }

  /**
   * 線上房間：有真人加入，頂替一個電腦的位置。
   * @returns {object|null} 新的角色；沒有空位時回傳 null
   */
  addHuman(id, name) {
    const slot = this.state.players.findIndex((p) => p.isBot);
    if (slot < 0) return null;
    const p = replacePlayer(this.state, slot, { id, name, isBot: false });
    this.humanCommands.set(id, emptyCommand());
    return p;
  }

  /** 線上房間：真人離開，位置換回電腦 */
  removeHuman(id) {
    const slot = this.state.players.findIndex((p) => p.id === id);
    this.humanCommands.delete(id);
    if (slot < 0) return;
    const n = this.nextBotNo++;
    replacePlayer(this.state, slot, { id: `bot${n}`, name: `電腦 ${((n - 1) % 99) + 1}`, isBot: true });
  }

  get humanCount() {
    return this.state.players.filter((p) => !p.isBot).length;
  }

  /** 設定某個真人玩家這一幀的指令 */
  setCommand(playerId, cmd) {
    this.humanCommands.set(playerId, cmd);
  }

  /** 推進一個 tick */
  tick() {
    const commands = new Map();
    for (const p of this.state.players) {
      if (p.isBot) {
        commands.set(p.id, botCommand(this.state, p));
      } else {
        commands.set(p.id, this.humanCommands.get(p.id) ?? emptyCommand());
      }
    }
    step(this.state, commands);

    // 指令是單幀有效，送出後就清掉一次性的按鍵
    for (const [id, cmd] of this.humanCommands) {
      this.humanCommands.set(id, {
        ...cmd,
        attack: false,
        use: null,
        interact: false,
        answer: null,
        pick: null,
      });
    }

    return this.state;
  }

  get ended() {
    return this.state.status === 'ended';
  }

  /** 不渲染畫面，一口氣跑完整局。研究模式與平衡測試用。 */
  runToEnd(maxTicks = MATCH_TICKS + 10) {
    let guard = 0;
    while (!this.ended && guard++ < maxTicks) this.tick();
    return leaderboard(this.state);
  }
}

/**
 * 批次模擬：跑 n 局全電腦對戰，回傳統計。
 * 用來驗證「只打不答題的玩家，排名應明顯低於會答題的玩家」（企劃書第 8 節）。
 */
export function batchSimulate({ seeds, questions, roomSize = ROOM_SIZE }) {
  const results = [];
  for (const seed of seeds) {
    const m = new Match({ seed, questions, roomSize });
    results.push({ seed, board: m.runToEnd() });
  }
  return results;
}
