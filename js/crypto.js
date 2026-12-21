// Funções compartilhadas entre o transmissor e o visualizador.

// Servidores STUN públicos (ajudam a conexão direta atravessar roteadores).
const LIVECAM_PEER_OPTIONS = {
  debug: 1,
  config: {
    iceServers: [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun.cloudflare.com:3478" }
    ]
  }
};

// A senha nunca sai do navegador: o transmissor envia um desafio aleatório
// e o espectador responde com uma assinatura HMAC feita com a senha.
async function deriveLiveCamKey(password, room) {
  const enc = new TextEncoder();
  const material = await crypto.subtle.importKey(
    "raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: enc.encode("livecam:" + room), iterations: 180000, hash: "SHA-256" },
    material,
    { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    ["sign", "verify"]
  );
}

function fromBase64(text) {
  return Uint8Array.from(atob(text), c => c.charCodeAt(0));
}

function toBase64(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

async function liveCamProof(password, room, nonce) {
  const key = await deriveLiveCamKey(password, room);
  const sig = await crypto.subtle.sign("HMAC", key, fromBase64(nonce));
  return toBase64(sig);
}

function randomRoomId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

function randomNonce() {
  return toBase64(crypto.getRandomValues(new Uint8Array(32)));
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

// Timer que roda num Web Worker. Com o computador bloqueado o navegador
// atrasa os timers normais da página, mas não os de um Worker.
function startTicker(callback, ms) {
  const code = "setInterval(() => postMessage(0), " + ms + ");";
  const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  const worker = new Worker(url);
  worker.onmessage = callback;
  return worker;
}

// Relógio atualizado a cada segundo.
function startLiveClock(elementId) {
  const element = document.getElementById(elementId);
  if (!element) return null;

  function updateClock() {
    element.textContent = new Date().toLocaleString("pt-BR", {
      day: "2-digit", month: "2-digit", year: "numeric",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false
    });
  }

  updateClock();
  return setInterval(updateClock, 1000);
}
