/**
 * 線上多人伺服器：Cloudflare Worker + Durable Object。
 *
 * 每個房間是一個 Durable Object（全世界只有一份），模擬核心在裡面以每秒 20 次推進。
 * 瀏覽器透過 WebSocket 連進來：送指令、收快照、聊天。
 *
 *  - 房間永遠是 8 個角色，真人不足由電腦補滿；有人加入就頂替一個電腦，離開就換回電腦。
 *  - 沒有時間限制（無盡模式），隨時可以加入。
 *  - 沒有人在線時停止推進，不浪費資源；下次有人來就從頭開一場。
 *
 * 模擬核心（src/sim）與網路格式（src/net/protocol.js）直接 import 瀏覽器用的同一份程式。
 */

import { DurableObject } from 'cloudflare:workers';
import { Match } from '../../src/sim/match.js';
import { TICK_RATE } from '../../src/sim/constants.js';
import {
  encodeShared,
  encodePrivate,
  CommandBuffer,
  cleanName,
  cleanText,
  CHAT_MAX,
} from '../../src/net/protocol.js';
import { randomName } from '../../src/net/names.js';
import questionBank from '../../data/questions.json';

/** 允許連線的網頁來源：正式網站與本機開發 */
const ALLOWED_ORIGINS = [/^https:\/\/wangnick1004\.github\.io$/, /^http:\/\/localhost(:\d+)?$/, /^http:\/\/127\.0\.0\.1(:\d+)?$/];

const CHAT_HISTORY = 30;
/** 聊天室每兩小時清空一次（第十一輪回饋） */
const CHAT_CLEAR_MS = 2 * 60 * 60 * 1000;
/** 每個人兩則聊天之間至少隔多久（毫秒） */
const CHAT_GAP_MS = 1000;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/health') return new Response('ok');
    if (url.pathname !== '/ws') return new Response('鬱金香豪宅大亂鬥 伺服器', { status: 404 });

    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('需要 WebSocket', { status: 426 });
    }
    const origin = request.headers.get('Origin') ?? '';
    if (!ALLOWED_ORIGINS.some((re) => re.test(origin))) {
      return new Response('不允許的來源', { status: 403 });
    }
    // 房間名稱只允許英數與連字號，避免被拿來開無限多個房間
    const room = (url.searchParams.get('room') ?? 'main').replace(/[^a-zA-Z0-9-]/g, '').slice(0, 24) || 'main';
    const stub = env.ROOM.get(env.ROOM.idFromName(room));
    return stub.fetch(request);
  },
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.match = null;
    /** WebSocket -> { id, name, lastChat } */
    this.clients = new Map();
    this.chat = [];
    this.chatClearedAt = Date.now();
    this.timer = null;
    this.nextId = 1;
    this.lastBulbKey = '';
    this.pendingEvents = [];
  }

  async fetch() {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();
    this.onOpen(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  onOpen(ws) {
    this.clients.set(ws, { id: null, name: null, lastChat: 0, cmds: new CommandBuffer() });
    ws.addEventListener('message', (ev) => this.onMessage(ws, ev.data));
    ws.addEventListener('close', () => this.onClose(ws));
    ws.addEventListener('error', () => this.onClose(ws));
  }

  ensureMatch() {
    if (this.match) return;
    this.match = new Match({
      seed: Math.floor(Math.random() * 1e9),
      questions: questionBank.questions,
      endless: true,
    });
    this.lastBulbKey = '';
  }

  onMessage(ws, data) {
    let msg;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    const c = this.clients.get(ws);
    if (!c) return;

    if (msg.t === 'hello' && !c.id) {
      this.ensureMatch();
      const id = `h${Date.now().toString(36)}${(this.nextId++).toString(36)}`;
      const name = cleanName(msg.name) || randomName();
      const p = this.match.addHuman(id, name);
      if (!p) {
        send(ws, { t: 'full' });
        ws.close(4000, 'full');
        return;
      }
      c.id = id;
      c.name = name;
      this.lastBulbKey = ''; // 新來的人需要完整的球根清單
      this.maybeClearChat();
      send(ws, { t: 'welcome', you: id, chat: this.chat, clearAt: this.chatClearedAt + CHAT_CLEAR_MS });
      this.system(`${name} 加入了花園`);
      this.start();
      return;
    }
    if (!c.id) return;

    if (msg.t === 'cmd' && msg.c && typeof msg.c === 'object') {
      c.cmds.receive(msg.c);
      return;
    }

    if (msg.t === 'chat') {
      const now = Date.now();
      if (now - c.lastChat < CHAT_GAP_MS) return;
      const text = cleanText(msg.text, CHAT_MAX);
      if (!text) return;
      c.lastChat = now;
      this.pushChat({ id: c.id, name: c.name, text, at: now });
      return;
    }

    if (msg.t === 'name') {
      const name = cleanName(msg.name);
      if (!name || name === c.name) return;
      const p = this.match.state.players.find((x) => x.id === c.id);
      if (p) p.name = name;
      this.system(`${c.name} 改名為 ${name}`);
      c.name = name;
    }
  }

  onClose(ws) {
    const c = this.clients.get(ws);
    if (!c) return;
    this.clients.delete(ws);
    if (c.id && this.match) {
      this.match.removeHuman(c.id);
      this.lastBulbKey = '';
      this.system(`${c.name} 離開了`);
    }
    if (![...this.clients.values()].some((x) => x.id)) this.stop();
  }

  /** 時間到就清空聊天紀錄，並通知所有人把畫面上的訊息也清掉 */
  maybeClearChat() {
    const now = Date.now();
    if (now - this.chatClearedAt < CHAT_CLEAR_MS) return;
    this.chatClearedAt = now;
    this.chat = [];
    this.broadcast(JSON.stringify({ t: 'chatclear', clearAt: now + CHAT_CLEAR_MS }));
  }

  system(text) {
    this.pushChat({ id: null, name: null, text, at: Date.now() });
  }

  pushChat(entry) {
    this.chat.push(entry);
    if (this.chat.length > CHAT_HISTORY) this.chat.shift();
    this.broadcast(JSON.stringify({ t: 'chat', ...entry }));
  }

  broadcast(text) {
    for (const [ws, c] of this.clients) {
      if (!c.id) continue;
      try {
        ws.send(text);
      } catch {
        /* 斷線的會在 close 事件裡清掉 */
      }
    }
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), 1000 / TICK_RATE);
  }

  /** 沒有人了：停止推進；房間的狀態留著，短時間內回來還是同一場 */
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    // 人都走了就重開，下一位進來的人不會面對一群已經長很大的電腦
    this.match = null;
  }

  tick() {
    if (!this.match) return;
    for (const c of this.clients.values()) {
      if (c.id) this.match.setCommand(c.id, c.cmds.take());
    }
    const state = this.match.tick();
    this.maybeClearChat();
    const events = state.events;

    const bulbKey = `${state.bulbs.length}:${state.nextBulbId}`;
    const withBulbs = bulbKey !== this.lastBulbKey;
    this.lastBulbKey = bulbKey;

    const shared = encodeShared(state, events, withBulbs);
    // 共用的部分只序列化一次，每個人再接上自己的那一小段
    const head = JSON.stringify(shared).slice(0, -1);
    for (const [ws, c] of this.clients) {
      if (!c.id) continue;
      try {
        ws.send(`${head},"me":${JSON.stringify(encodePrivate(state, c.id))}}`);
      } catch {
        /* 同上 */
      }
    }
  }
}

function send(ws, obj) {
  try {
    ws.send(JSON.stringify(obj));
  } catch {
    /* 已斷線 */
  }
}
