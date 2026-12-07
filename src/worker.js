import html from "./chokutsu_p2p.html";
import { DurableObject } from "cloudflare:workers";

// 紛らわしい文字(0 O 1 I)を除いた32文字。8文字で 32^8 ≒ 1.1兆通り
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/;
const ROOM_TTL_MS = 10 * 60 * 1000; // ペアリングコードの有効期限
const AFTER_ANSWER_MS = 30 * 1000;  // 応答を中継したあと部屋を片付けるまで
const MAX_MESSAGE = 32 * 1024;      // SDP 1通あたりの上限

function makeCode() {
  const b = crypto.getRandomValues(new Uint8Array(8));
  let s = "";
  for (const x of b) s += ALPHABET[x & 31];
  return s;
}

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json; charset=utf-8" } });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/" || path === "/chokutsu_p2p.html") {
      return new Response(html, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-cache",
        },
      });
    }

    if (path === "/api/host" || path.startsWith("/api/join/")) {
      if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected WebSocket", { status: 426 });

      if (path === "/api/host") {
        // 使われていないコードが見つかるまで数回試す
        for (let i = 0; i < 6; i++) {
          const code = makeCode();
          const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
          const res = await stub.fetch(new Request(`https://room/?role=host&code=${code}`, request));
          if (res.status !== 409) return res;
        }
        return json({ error: "busy" }, 503);
      }

      const code = decodeURIComponent(path.slice("/api/join/".length)).toUpperCase().replace(/[^A-Z0-9]/g, "");
      if (!CODE_RE.test(code)) return json({ error: "badcode" }, 400);
      const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
      return stub.fetch(new Request(`https://room/?role=guest&code=${code}`, request));
    }

    return new Response("Not Found", { status: 404 });
  },
};

/**
 * 1つのペアリングコード = 1つの部屋。
 * 招待側(host)のoffer(SDP)を預かり、参加側(guest)のanswerを招待側へ中継するだけ。
 * チャットやファイルはここを通らない。
 */
export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // 接続維持の ping に、DOを起こさず pong を返す
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  send(ws, obj) {
    try { ws.send(JSON.stringify(obj)); } catch (_) { /* 切断済み */ }
  }

  async fetch(request) {
    const url = new URL(request.url);
    const role = url.searchParams.get("role");
    const code = url.searchParams.get("code");
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    if (role === "host") {
      const used = this.ctx.getWebSockets("host").length > 0 || (await this.ctx.storage.get("born"));
      if (used) return new Response("taken", { status: 409 });
      await this.ctx.storage.put("born", Date.now());
      await this.ctx.storage.setAlarm(Date.now() + ROOM_TTL_MS);
      this.ctx.acceptWebSocket(server, ["host"]);
      this.send(server, { t: "ready", code });
      return new Response(null, { status: 101, webSocket: client });
    }

    // guest
    this.ctx.acceptWebSocket(server, ["guest"]);
    const host = this.ctx.getWebSockets("host")[0];
    const guests = this.ctx.getWebSockets("guest").filter((w) => w !== server);
    if (!host) {
      this.send(server, { t: "error", e: "nocode" });
      server.close(4004, "nocode");
    } else if (guests.length > 0 || (await this.ctx.storage.get("answered"))) {
      this.send(server, { t: "error", e: "used" });
      server.close(4009, "used");
    } else {
      this.send(host, { t: "guest" });
      const offer = await this.ctx.storage.get("offer");
      if (offer) this.send(server, { t: "offer", sdp: offer });
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    if (typeof message !== "string" || message.length > MAX_MESSAGE) return;
    let m;
    try { m = JSON.parse(message); } catch (_) { return; }
    if (!m || typeof m.sdp !== "string") return;
    const [role] = this.ctx.getTags(ws);

    if (role === "host" && m.t === "offer") {
      await this.ctx.storage.put("offer", m.sdp);
      const guest = this.ctx.getWebSockets("guest")[0];
      if (guest) this.send(guest, { t: "offer", sdp: m.sdp });
    } else if (role === "guest" && m.t === "answer") {
      if (await this.ctx.storage.get("answered")) return; // 1回限り
      const host = this.ctx.getWebSockets("host")[0];
      if (!host) return;
      await this.ctx.storage.put("answered", true);
      await this.ctx.storage.delete("offer");
      this.send(host, { t: "answer", sdp: m.sdp });
      await this.ctx.storage.setAlarm(Date.now() + AFTER_ANSWER_MS);
    }
  }

  async webSocketClose(ws, code, reason) {
    try { ws.close(code === 1005 ? 1000 : code, reason); } catch (_) {}
    const [role] = this.ctx.getTags(ws);
    if (role === "host") {
      // 招待側が離れたらコードは無効
      for (const g of this.ctx.getWebSockets("guest")) {
        this.send(g, { t: "error", e: "hostleft" });
        try { g.close(4000, "hostleft"); } catch (_) {}
      }
      await this.ctx.storage.deleteAll();
      await this.ctx.storage.put("born", Date.now()); // 同じコードの再利用を防ぐ
      await this.ctx.storage.setAlarm(Date.now() + AFTER_ANSWER_MS);
    } else if (role === "guest" && !(await this.ctx.storage.get("answered"))) {
      const host = this.ctx.getWebSockets("host")[0];
      if (host) this.send(host, { t: "guestleft" });
    }
  }

  async webSocketError(ws) {
    try { ws.close(1011, "error"); } catch (_) {}
  }

  async alarm() {
    for (const ws of this.ctx.getWebSockets()) {
      this.send(ws, { t: "error", e: "expired" });
      try { ws.close(4001, "expired"); } catch (_) {}
    }
    await this.ctx.storage.deleteAll();
  }
}
