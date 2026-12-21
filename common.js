// Funções compartilhadas entre a página de transmissão e a de visualização.

// A senha nunca é publicada. O endereço (ID) da transmissão no servidor de
// sinalização é derivado da senha com PBKDF2. Quem não sabe a senha não
// consegue calcular o ID e, portanto, não encontra a câmera.
async function derivarIdCamera(senha) {
  const cfg = window.CAM_CONFIG;
  const enc = new TextEncoder();
  const chave = await crypto.subtle.importKey(
    "raw", enc.encode(senha), "PBKDF2", false, ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: enc.encode("webcam-pages:" + cfg.SALA), iterations: 300000 },
    chave, 160
  );
  const hex = [...new Uint8Array(bits)].map(b => b.toString(16).padStart(2, "0")).join("");
  return "cam-" + hex;
}

function opcoesPeer() {
  const cfg = window.CAM_CONFIG;
  const opts = { config: { iceServers: cfg.ICE_SERVERS }, debug: 1 };
  if (cfg.SERVIDOR_PEERJS) Object.assign(opts, cfg.SERVIDOR_PEERJS);
  return opts;
}

// Relógio que roda num Web Worker. O Chrome reduz bastante os timers da
// página quando ela está em segundo plano/oculta; os de um Worker não sofrem
// essa limitação intensa. Usado como "batimento cardíaco" da transmissão.
function criarRelogio(intervaloMs, callback) {
  const codigo = `setInterval(() => postMessage(0), ${intervaloMs});`;
  const url = URL.createObjectURL(new Blob([codigo], { type: "text/javascript" }));
  const w = new Worker(url);
  w.onmessage = callback;
  return w;
}
