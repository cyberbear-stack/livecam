(() => {

  const $ = id => document.getElementById(id);

  const room = roomFromUrl();
  const hostId = "livecam-" + room;

  let ws = null;          // conexão com o servidor de sinalização
  let pc = null;          // conexão de vídeo com o transmissor
  let channel = null;     // canal para avisar que ainda estamos assistindo
  let password = null;
  let wanted = false;     // o usuário quer assistir
  let accepted = false;   // a senha já foi aceita nesta sessão
  let streaming = false;  // o vídeo já chegou nesta tentativa
  let retryTimer = null;
  let replyTimer = null;
  let clockTimer = null;
  let lastDecoded = -1;
  let lastDecodedAt = 0;
  let frozen = false;

  if (!room || !/^[0-9a-f]{32}$/.test(room)) {
    setMessage("Link inválido. Abra o link exibido no programa transmissor.", true);
    $("connect").disabled = true;
    return;
  }

  // ---------- Utilidades ----------

  function signal(socket, type, payload) {
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type, dst: hostId, payload }));
    }
  }

  function showClock(show) {
    $("clock").classList.toggle("hidden", !show);
    if (clockTimer) {
      clearInterval(clockTimer);
      clockTimer = null;
    }
    if (show) clockTimer = startLiveClock("clock");
  }

  function waitForIce(peer, ms) {
    return new Promise(resolve => {
      if (peer.iceGatheringState === "complete") return resolve();
      const timer = setTimeout(resolve, ms);
      peer.addEventListener("icegatheringstatechange", () => {
        if (peer.iceGatheringState === "complete") {
          clearTimeout(timer);
          resolve();
        }
      });
    });
  }

  // ---------- Encerrar / tentar de novo ----------

  // Zera as referências ANTES de fechar, para que os eventos disparados
  // pelo próprio fechamento sejam ignorados.
  function teardown() {
    const [oldWs, oldPc, oldChannel] = [ws, pc, channel];
    ws = null;
    pc = null;
    channel = null;
    streaming = false;
    clearTimeout(replyTimer);
    replyTimer = null;
    signal(oldWs, "OFFER", { t: "bye" });   // libera a vaga na hora
    try { oldChannel?.close(); } catch (_) {}
    try { oldPc?.close(); } catch (_) {}
    try { oldWs?.close(); } catch (_) {}
  }

  function stop(message, error = false) {
    wanted = false;
    accepted = false;
    clearTimeout(retryTimer);
    retryTimer = null;
    teardown();
    $("screen").srcObject = null;
    showClock(false);
    $("connect").disabled = false;
    $("disconnect").disabled = true;
    $("password").disabled = false;
    setStatus("Desconectado");
    if (message) setMessage(message, error);
  }

  function retry(ms, message) {
    if (!wanted || retryTimer) return;
    teardown();
    setStatus("Reconectando");
    setMessage(message);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (wanted) connect();
    }, ms);
  }

  function lost() {
    if (!wanted) return;
    if (accepted) retry(4000, "Conexão perdida. Reconectando…");
    else stop("Não foi possível conectar. Verifique se o transmissor está ligado.", true);
  }

  // ---------- Conexão ----------

  function connect() {
    teardown();
    setStatus("Conectando");

    const myId = "livecamv-" + randomHex(12);
    const token = randomHex(8);
    const socket = new WebSocket(
      `${LIVECAM_SIGNAL}peerjs?key=peerjs&id=${myId}&token=${token}&version=1.5.5`
    );
    ws = socket;

    socket.onmessage = event => {
      if (ws !== socket) return;
      let msg;
      try { msg = JSON.parse(event.data); } catch (_) { return; }
      onSignal(socket, msg);
    };

    socket.onclose = () => {
      if (ws !== socket) return;
      ws = null;
      // Com o vídeo já chegando, a sinalização não é mais necessária.
      if (!streaming) lost();
    };

    // Se o transmissor não responder, desiste desta tentativa.
    replyTimer = setTimeout(() => {
      if (!streaming) {
        if (accepted) retry(5000, "O transmissor não respondeu. Tentando novamente…");
        else stop("O transmissor não respondeu. Verifique se ele está ligado.", true);
      }
    }, 30000);
  }

  async function onSignal(socket, msg) {
    if (msg.type === "OPEN") {
      signal(socket, "OFFER", { t: "hello" });
      return;
    }
    if (msg.type === "ID-TAKEN") {
      retry(1000, "Conectando…");
      return;
    }
    if (msg.type === "EXPIRE" && msg.src === hostId) {
      if (accepted) retry(5000, "Transmissão fora do ar. Tentando novamente…");
      else stop("Transmissão não encontrada. Verifique se o programa transmissor está ligado.", true);
      return;
    }
    if (msg.type !== "ANSWER" || msg.src !== hostId) return;

    const p = msg.payload || {};

    if (p.t === "challenge") {
      try {
        const proof = await liveCamProof(password, room, p.nonce);
        signal(socket, "OFFER", { t: "proof", proof });
      } catch (_) {
        stop("Falha na autenticação.", true);
      }

    } else if (p.t === "denied") {
      stop("Senha incorreta.", true);

    } else if (p.t === "full") {
      retry(30000, "Limite de cinco espectadores atingido. Tentando novamente em 30 segundos…");

    } else if (p.t === "offer") {
      accepted = true;
      setStatus("Autenticado");
      setMessage("Senha aceita. Conectando o vídeo...");
      // O transmissor informa os servidores de conexão (STUN/TURN) a usar.
      const ice = Array.isArray(p.ice) && p.ice.length ? p.ice : LIVECAM_ICE_SERVERS;
      await startVideo(socket, p.sdp, ice);

    } else if (p.t === "bye") {
      if (accepted) retry(5000, "O transmissor reiniciou. Reconectando…");
    }
  }

  async function startVideo(socket, sdp, iceServers) {
    let peer;
    try {
      peer = new RTCPeerConnection({ iceServers });
    } catch (_) {
      peer = new RTCPeerConnection({ iceServers: LIVECAM_ICE_SERVERS });
    }
    pc = peer;
    const remote = new MediaStream();

    peer.ontrack = event => {
      if (pc !== peer) return;
      remote.addTrack(event.track);
      showStream(remote);
    };

    peer.ondatachannel = event => {
      if (pc !== peer) return;
      channel = event.channel;
    };

    let unstableTimer = null;
    peer.onconnectionstatechange = () => {
      if (pc !== peer) return;
      const state = peer.connectionState;
      clearTimeout(unstableTimer);
      if (state === "failed" || state === "closed") {
        lost();
      } else if (state === "disconnected") {
        setStatus("Sinal instável");
        // Se não se recuperar em 8 s, reconecta do zero.
        unstableTimer = setTimeout(() => { if (pc === peer) lost(); }, 8000);
      } else if (state === "connected" && streaming) {
        setStatus("Ao vivo");
      }
    };

    try {
      await peer.setRemoteDescription({ type: "offer", sdp });
      await peer.setLocalDescription(await peer.createAnswer());
      await waitForIce(peer, 4000);
      if (pc !== peer) return;
      signal(socket, "OFFER", { t: "answer", sdp: peer.localDescription.sdp });
    } catch (_) {
      lost();
    }
  }

  function showStream(remote) {
    const video = $("screen");
    if (video.srcObject !== remote) video.srcObject = remote;

    if (!streaming) {
      streaming = true;
      clearTimeout(replyTimer);
      lastDecoded = -1;
      lastDecodedAt = Date.now();
      frozen = false;
      $("disconnect").disabled = false;
      // A data e a hora já vêm gravadas na imagem pelo transmissor.
      showClock(false);
      setStatus("Ao vivo");
      setMessage("Conectado. Recebendo transmissão em tempo real.");
    }

    video.play().catch(() => {
      // O navegador bloqueou o som automático: toca sem som.
      video.muted = true;
      video.play().catch(() => {});
      setMessage("Conectado. Clique no ícone de som do vídeo para ouvir o áudio.");
    });
  }

  // Confere se a imagem continua chegando. Se congelar, avisa; se ficar
  // congelada por muito tempo, reconecta.
  async function checkFrames() {
    const peer = pc;
    if (!peer || !streaming) return;

    let decoded = null;
    try {
      const stats = await peer.getStats();
      stats.forEach(r => {
        if (r.type === "inbound-rtp" && r.kind === "video") decoded = r.framesDecoded || 0;
      });
    } catch (_) {}
    if (decoded === null || pc !== peer) return;

    const now = Date.now();
    if (decoded !== lastDecoded) {
      lastDecoded = decoded;
      lastDecodedAt = now;
      if (frozen) {
        frozen = false;
        setStatus("Ao vivo");
        setMessage("Conectado. Recebendo transmissão em tempo real.");
      }
    } else if (now - lastDecodedAt > 15000) {
      retry(1000, "A imagem não voltou. Reconectando…");
    } else if (now - lastDecodedAt > 8000 && !frozen) {
      frozen = true;
      setStatus("Sem imagem");
      setMessage("A imagem parou. Aguardando a câmera voltar…");
    }
  }

  // A cada 5 s: sinal de vida para o transmissor e para o servidor,
  // e conferência da imagem.
  startTicker(() => {
    if (channel && channel.readyState === "open") {
      try { channel.send("ping"); } catch (_) {}
    }
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "HEARTBEAT" }));
    }
    checkFrames();
  }, 5000);

  // ---------- Botões ----------

  $("form").addEventListener("submit", e => {
    e.preventDefault();
    password = $("password").value;

    if (!password) {
      setMessage("Digite a senha.", true);
      return;
    }

    wanted = true;
    accepted = false;
    $("connect").disabled = true;
    $("disconnect").disabled = false;
    $("password").disabled = true;
    setMessage("Conectando ao transmissor...");
    connect();
  });

  $("disconnect").addEventListener("click", () => stop("Desconectado."));

  window.addEventListener("pagehide", teardown);

})();
