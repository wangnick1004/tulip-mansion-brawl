/**
 * 瀏覽器端的連線：連上 Cloudflare 上的房間，送指令、收快照、聊天。
 *
 * 模擬只在伺服器上跑；這裡把收到的快照套到本地的 state，畫面層照常讀 state 畫圖，
 * 完全不知道自己是在單機還是線上。
 */

import { applySnapshot, createClientState } from './protocol.js';

/** 正式伺服器。開發時可以在網址加 ?server=ws://localhost:8787/ws 指到本機 */
export const DEFAULT_SERVER = 'wss://tulip-brawl-server.mist-ride.workers.dev/ws';

export class NetClient {
  /**
   * @param {object} o
   * @param {string} o.server
   * @param {string} o.room
   * @param {string} o.name
   * @param {Array<object>} o.questions
   * @param {(info: {you: string, chat: Array}) => void} o.onWelcome
   * @param {(entry: object) => void} o.onChat
   * @param {(status: 'connecting'|'online'|'reconnecting'|'offline'|'full') => void} o.onStatus
   */
  constructor(o) {
    this.o = o;
    this.room = o.room;
    this.state = createClientState(o.questions);
    this.selfId = null;
    this.queue = [];
    this.ws = null;
    this.tries = 0;
    this.closedByUs = false;
    this.lastSent = '';
    this.lastSentAt = 0;
    this.pending = null;
  }

  connect() {
    this.closedByUs = false;
    this.o.onStatus?.(this.tries ? 'reconnecting' : 'connecting');
    const url = `${this.o.server}?room=${encodeURIComponent(this.room)}`;
    let ws;
    try {
      ws = new WebSocket(url);
    } catch {
      this.o.onStatus?.('offline');
      return;
    }
    this.ws = ws;
    // 太久沒連上就放棄（學校網路有時會擋 WebSocket）
    const giveUp = setTimeout(() => {
      if (ws.readyState !== WebSocket.OPEN) ws.close();
    }, 6000);

    ws.onopen = () => {
      clearTimeout(giveUp);
      ws.send(JSON.stringify({ t: 'hello', name: this.o.name }));
    };
    ws.onmessage = (ev) => {
      let m;
      try {
        m = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (m.t === 's') {
        this.queue.push(m);
        // 分頁在背景時不會跑畫面，快照只留最近幾份，不要越堆越多
        if (this.queue.length > 40) this.queue.splice(0, this.queue.length - 40);
      } else if (m.t === 'welcome') {
        this.selfId = m.you;
        this.tries = 0;
        this.state = createClientState(this.o.questions);
        this.queue = [];
        this.o.onStatus?.('online');
        this.o.onWelcome?.(m);
      } else if (m.t === 'chat') {
        this.o.onChat?.(m);
      } else if (m.t === 'chatclear') {
        this.o.onChatClear?.(m);
      } else if (m.t === 'full') {
        this.closedByUs = true;
        this.o.onStatus?.('full');
      }
    };
    ws.onclose = () => {
      clearTimeout(giveUp);
      if (this.ws !== ws || this.closedByUs) return;
      this.selfId = null;
      // 斷線自動重連：1、2、4、8 秒，再不行就當作離線
      if (this.tries < 4) {
        const wait = 1000 * 2 ** this.tries++;
        this.o.onStatus?.('reconnecting');
        setTimeout(() => this.connect(), wait);
      } else {
        this.o.onStatus?.('offline');
      }
    };
  }

  close() {
    this.closedByUs = true;
    this.ws?.close();
  }

  get online() {
    return !!this.selfId && this.ws?.readyState === WebSocket.OPEN;
  }

  /**
   * 每個 tick 呼叫一次。指令沒變就不送（省流量，也省伺服器的請求數），
   * 但至少每 0.5 秒送一次，讓伺服器知道我們還在。
   */
  sendCommand(cmd) {
    if (!this.online) return;
    const c = {
      mx: round(cmd.mx),
      mz: round(cmd.mz),
      ax: round(cmd.ax),
      az: round(cmd.az),
    };
    if (cmd.attack) c.attack = true;
    if (cmd.spin) c.spin = true;
    if (cmd.shoot) c.shoot = true;
    if (cmd.interact) c.interact = true;
    if (cmd.use) c.use = cmd.use;
    if (cmd.answer !== null && cmd.answer !== undefined) c.answer = cmd.answer;
    if (cmd.pick !== null && cmd.pick !== undefined) c.pick = cmd.pick;
    const text = JSON.stringify({ t: 'cmd', c });
    const now = performance.now();
    if (text === this.lastSent && now - this.lastSentAt < 500) return;
    this.lastSent = text;
    this.lastSentAt = now;
    this.ws.send(text);
  }

  sendChat(text) {
    if (this.online) this.ws.send(JSON.stringify({ t: 'chat', text }));
  }

  setName(name) {
    this.o.name = name;
    if (this.online) this.ws.send(JSON.stringify({ t: 'name', name }));
  }

  /**
   * 把收到的快照依序套上去，每一份呼叫一次 onEach（畫面層用它處理事件：特效、音效）。
   */
  drain(onEach) {
    if (!this.selfId) {
      this.queue = [];
      return;
    }
    while (this.queue.length) {
      const m = this.queue.shift();
      applySnapshot(this.state, m, this.selfId);
      onEach(this.state);
    }
  }
}

const round = (v) => Math.round((v ?? 0) * 100) / 100;
