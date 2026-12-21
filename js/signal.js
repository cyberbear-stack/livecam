// Conexão com os servidores de "apresentação" (MQTT e PeerJS).
// Cada "link" é a conexão com um servidor. Todos têm a mesma interface:
//   start(), sendToHost(objeto), ping(), close()
// e avisam por handlers.onReady(link), handlers.onMessage(objeto, link)
// e handlers.onClose(link).

// ---------------------------------------------------------------- MQTT

function mqttLength(n) {
  const out = [];
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) b |= 0x80;
    out.push(b);
  } while (n > 0);
  return out;
}

function mqttString(text) {
  const b = new TextEncoder().encode(text);
  return [b.length >> 8, b.length & 255, ...b];
}

function mqttPacket(first, body) {
  const head = [first, ...mqttLength(body.length)];
  const out = new Uint8Array(head.length + body.length);
  out.set(head);
  out.set(body, head.length);
  return out;
}

class MqttLink {
  constructor(url, subTopic, hostTopic, handlers) {
    this.url = url;
    this.name = url.replace(/^wss?:\/\//, "").replace(/[:/].*$/, "");
    this.subTopic = subTopic;
    this.hostTopic = hostTopic;
    this.handlers = handlers;
    this.ready = false;
    this.dead = false;
    this.buf = new Uint8Array(0);
    this.lastPing = 0;
  }

  start() {
    const ws = new WebSocket(this.url, ["mqtt"]);
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    ws.onopen = () => {
      const id = "lcv" + randomHex(8);
      const body = [...mqttString("MQTT"), 4, 0x02, 0, 60, ...mqttString(id)];
      this._raw(mqttPacket(0x10, body));
    };
    ws.onmessage = e => this._data(new Uint8Array(e.data));
    ws.onerror = () => {};
    ws.onclose = () => this._closed();
  }

  _raw(bytes) {
    try {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(bytes);
    } catch (_) {}
  }

  _data(chunk) {
    const merged = new Uint8Array(this.buf.length + chunk.length);
    merged.set(this.buf);
    merged.set(chunk, this.buf.length);
    let buf = merged;
    for (;;) {
      if (buf.length < 2) break;
      let len = 0, mult = 1, i = 1, done = false;
      while (i < buf.length && i <= 4) {
        const b = buf[i++];
        len += (b & 127) * mult;
        mult *= 128;
        if (!(b & 0x80)) { done = true; break; }
      }
      if (!done || buf.length < i + len) break;
      this._packet(buf[0], buf.subarray(i, i + len));
      buf = buf.subarray(i + len);
    }
    this.buf = buf.slice();
  }

  _packet(first, body) {
    const type = first >> 4;
    if (type === 2) {                       // CONNACK
      if (body[1] !== 0) return this.close();
      this._raw(mqttPacket(0x82, [0, 1, ...mqttString(this.subTopic), 0]));
    } else if (type === 9) {                // SUBACK
      if (!this.ready) {
        this.ready = true;
        this.handlers.onReady(this);
      }
    } else if (type === 3) {                // PUBLISH
      const qos = (first >> 1) & 3;
      const tlen = (body[0] << 8) | body[1];
      const topic = new TextDecoder().decode(body.subarray(2, 2 + tlen));
      const start = 2 + tlen + (qos ? 2 : 0);
      if (topic !== this.subTopic) return;
      let msg;
      try { msg = JSON.parse(new TextDecoder().decode(body.subarray(start))); } catch (_) { return; }
      this.handlers.onMessage(msg, this);
    }
  }

  sendToHost(obj) {
    const payload = new TextEncoder().encode(JSON.stringify(obj));
    const body = new Uint8Array([...mqttString(this.hostTopic), ...payload]);
    this._raw(mqttPacket(0x30, body));
  }

  ping() {
    const now = Date.now();
    if (this.ready && now - this.lastPing > 20000) {
      this.lastPing = now;
      this._raw(new Uint8Array([0xC0, 0]));
    }
  }

  close() {
    this._raw(new Uint8Array([0xE0, 0]));
    try { this.ws && this.ws.close(); } catch (_) {}
    this._closed();
  }

  _closed() {
    if (this.dead) return;
    this.dead = true;
    this.ready = false;
    this.handlers.onClose(this);
  }
}

// ---------------------------------------------------------------- PeerJS

class PeerLink {
  constructor(url, myId, hostId, handlers) {
    if (!url.endsWith("/")) url += "/";
    this.url = `${url}peerjs?key=peerjs&id=${myId}&token=${randomHex(8)}&version=1.5.5`;
    this.name = url.replace(/^wss?:\/\//, "").replace(/[:/].*$/, "");
    this.hostId = hostId;
    this.handlers = handlers;
    this.ready = false;
    this.dead = false;
  }

  start() {
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onmessage = e => {
      let msg;
      try { msg = JSON.parse(e.data); } catch (_) { return; }
      if (msg.type === "OPEN") {
        this.ready = true;
        this.handlers.onReady(this);
      } else if (msg.type === "ANSWER" && msg.src === this.hostId && msg.payload) {
        this.handlers.onMessage(msg.payload, this);
      }
    };
    ws.onerror = () => {};
    ws.onclose = () => this._closed();
  }

  _send(obj) {
    try {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj));
    } catch (_) {}
  }

  sendToHost(obj) {
    this._send({ type: "OFFER", dst: this.hostId, payload: obj });
  }

  ping() {
    if (this.ready) this._send({ type: "HEARTBEAT" });
  }

  close() {
    try { this.ws && this.ws.close(); } catch (_) {}
    this._closed();
  }

  _closed() {
    if (this.dead) return;
    this.dead = true;
    this.ready = false;
    this.handlers.onClose(this);
  }
}

// Cria a conexão com um servidor a partir de "mqtt:wss://..." ou "peerjs:wss://...".
function makeLink(spec, ids, handlers) {
  const i = spec.indexOf(":");
  const kind = spec.slice(0, i);
  const url = spec.slice(i + 1);
  if (kind === "mqtt") {
    return new MqttLink(url, `${ids.topic}/v/${ids.vid}`, `${ids.topic}/h`, handlers);
  }
  if (kind === "peerjs") {
    return new PeerLink(url, "livecamv-" + ids.vid, "livecam-" + ids.room, handlers);
  }
  return null;
}
