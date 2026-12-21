// Funções compartilhadas do visualizador.

// Servidores gratuitos que só "apresentam" o espectador ao transmissor.
// O vídeo não passa por eles. São usados vários ao mesmo tempo: basta um
// funcionar. Tudo o que passa por eles é criptografado com a senha.
const LIVECAM_SERVERS = [
  "mqtt:wss://broker.emqx.io:8084/mqtt",
  "mqtt:wss://broker.hivemq.com:8884/mqtt",
  "mqtt:wss://test.mosquitto.org:8081/mqtt",
  "peerjs:wss://0.peerjs.com:443/"
];

// Servidores STUN públicos (ajudam a conexão direta atravessar roteadores).
const LIVECAM_ICE_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" }
];

// A senha nunca sai do navegador. Dela é derivada (PBKDF2, igual ao
// transmissor) uma chave AES-GCM que cifra todas as mensagens.
async function liveCamKey(password, room) {
  const enc = new TextEncoder();
  const material = await crypto.subtle.importKey(
    "raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: enc.encode("livecam:" + room), iterations: 180000, hash: "SHA-256" },
    material, 256
  );
  const hmacKey = await crypto.subtle.importKey(
    "raw", bits, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const raw = await crypto.subtle.sign("HMAC", hmacKey, enc.encode("livecam-v2-enc"));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

// Nome dos "canais" nos servidores MQTT (não revela o link).
async function liveCamTopic(room) {
  const digest = await crypto.subtle.digest(
    "SHA-256", new TextEncoder().encode("livecam-topic:" + room)
  );
  const hex = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  return "livecam2/" + hex.slice(0, 32);
}

async function liveCamSeal(key, vid, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(JSON.stringify(obj));
  const ct = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(vid) }, key, data
  ));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return toBase64(out);
}

async function liveCamOpen(key, vid, text) {
  const raw = fromBase64(text);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: raw.slice(0, 12), additionalData: new TextEncoder().encode(vid) },
    key, raw.slice(12)
  );
  return JSON.parse(new TextDecoder().decode(plain));
}

function fromBase64(text) {
  return Uint8Array.from(atob(text), c => c.charCodeAt(0));
}

function toBase64(bytes) {
  let s = "";
  const arr = new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i += 8192) {
    s += String.fromCharCode.apply(null, arr.subarray(i, i + 8192));
  }
  return btoa(s);
}

function randomHex(bytes) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)),
    b => b.toString(16).padStart(2, "0")).join("");
}

function roomFromUrl() {
  return new URLSearchParams(location.search).get("room");
}

function setStatus(value) {
  const el = document.getElementById("status");
  if (el) el.textContent = value;
}

function setMessage(value, error = false) {
  const el = document.getElementById("message");
  if (el) {
    el.textContent = value;
    el.classList.toggle("error", error);
  }
}

// Timer que roda num Web Worker. Com a aba em segundo plano o navegador
// atrasa os timers normais da página, mas não os de um Worker.
function startTicker(callback, ms) {
  const code = "setInterval(() => postMessage(0), " + ms + ");";
  const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  const worker = new Worker(url);
  worker.onmessage = callback;
  return worker;
}
