
async function deriveLiveCamKey(password, room) {
  const enc = new TextEncoder();

  const material = await crypto.subtle.importKey(
    "raw",
    enc.encode(password),
    "PBKDF2",
    false,
    ["deriveKey"]
  );

  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: enc.encode("livecam:" + room),
      iterations: 180000,
      hash: "SHA-256"
    },
    material,
    {
      name: "HMAC",
      hash: "SHA-256",
      length: 256
    },
    false,
    ["sign", "verify"]
  );
}

async function liveCamProof(password, room, nonce) {
  const key = await deriveLiveCamKey(password, room);

  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    Uint8Array.from(
      atob(nonce),
      c => c.charCodeAt(0)
    )
  );

  return btoa(
    String.fromCharCode(...new Uint8Array(sig))
  );
}

function randomRoomId() {
  const bytes = crypto.getRandomValues(
    new Uint8Array(16)
  );

  return Array.from(
    bytes,
    b => b.toString(16).padStart(2, "0")
  ).join("");
}

function randomNonce() {
  const bytes = crypto.getRandomValues(
    new Uint8Array(32)
  );

  return btoa(
    String.fromCharCode(...bytes)
  );
}

function roomFromUrl() {
  return new URLSearchParams(
    location.search
  ).get("room");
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
