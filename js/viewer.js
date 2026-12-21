(() => {

  const $ = id => document.getElementById(id);

  const room = roomFromUrl();
  const hostId = "livecam-" + room;

  let peer = null;
  let conn = null;
  let call = null;
  let clockTimer = null;
  let retryTimer = null;
  let password = null;
  let wanted = false;     // o usuário quer assistir
  let accepted = false;   // a senha já foi aceita nesta sessão
  let lastDecoded = -1;   // quadros de vídeo recebidos
  let lastDecodedAt = 0;
  let frozen = false;

  if (!room) {
    setMessage("Link inválido. Abra o link enviado por quem está transmitindo.", true);
    $("connect").disabled = true;
    return;
  }

  // ---------- Conexão ----------

  // Zera as referências ANTES de fechar, para que os eventos "close"
  // disparados pelo próprio fechamento sejam ignorados.
  function teardown() {
    const [oldCall, oldConn, oldPeer] = [call, conn, peer];
    call = null;
    conn = null;
    peer = null;
    try { oldCall?.close(); } catch (_) {}
    try { oldConn?.close(); } catch (_) {}
    try { oldPeer?.destroy(); } catch (_) {}
  }

  function showClock(show) {
    $("clock").classList.toggle("hidden", !show);
    if (clockTimer) {
      clearInterval(clockTimer);
      clockTimer = null;
    }
    if (show) clockTimer = startLiveClock("clock");
  }

  // Encerra de vez (botão Desconectar, senha errada etc.).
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

  // Tenta de novo sozinho depois de alguns segundos.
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
    else stop("Não foi possível conectar. Tente novamente.", true);
  }

  function connect() {
    teardown();
    setStatus("Conectando");

    const p = new Peer(undefined, LIVECAM_PEER_OPTIONS);
    peer = p;

    p.on("open", () => {
      if (peer !== p) return;
      const c = p.connect(hostId, { reliable: true });
      conn = c;

      c.on("data", async data => {
        if (!data || conn !== c) return;

        if (data.type === "challenge") {
          try {
            const proof = await liveCamProof(password, room, data.nonce);
            c.send({ type: "proof", proof });
          } catch (_) {
            stop("Falha na autenticação.", true);
          }

        } else if (data.type === "accepted") {
          accepted = true;
          setStatus("Autenticado");
          setMessage("Senha aceita. Aguardando vídeo...");

        } else if (data.type === "denied") {
          stop("Senha incorreta.", true);

        } else if (data.type === "full") {
          retry(30000, "Limite de cinco espectadores atingido. Tentando novamente em 30 segundos…");
        }
      });

      c.on("close", () => { if (conn === c) lost(); });
      c.on("error", () => { if (conn === c) lost(); });
    });

    p.on("call", incoming => {
      if (peer !== p || incoming.peer !== hostId) {
        incoming.close();
        return;
      }

      call = incoming;

      incoming.on("stream", remoteStream => {
        if (call !== incoming) return;
        lastDecoded = -1;
        lastDecodedAt = Date.now();
        frozen = false;
        const video = $("screen");
        if (video.srcObject !== remoteStream) video.srcObject = remoteStream;

        $("disconnect").disabled = false;
        showClock(true);
        setStatus("Ao vivo");
        setMessage("Conectado. Recebendo transmissão em tempo real.");

        video.play().catch(() => {
          // O navegador bloqueou o som automático: toca sem som.
          video.muted = true;
          video.play().catch(() => {});
          setMessage("Conectado. Clique no ícone de som do vídeo para ouvir o áudio.");
        });
      });

      incoming.on("close", () => { if (call === incoming) lost(); });
      incoming.on("error", () => { if (call === incoming) lost(); });

      incoming.answer();

      incoming.peerConnection?.addEventListener("connectionstatechange", () => {
        if (call === incoming && incoming.peerConnection.connectionState === "failed") lost();
      });
    });

    p.on("error", err => {
      if (peer !== p) return;
      if (err.type === "peer-unavailable") {
        if (accepted) retry(5000, "Transmissão fora do ar. Tentando novamente…");
        else stop("Transmissão não encontrada. Verifique se ela está ativa.", true);
      } else if (accepted) {
        retry(5000, "Problema de conexão. Tentando novamente…");
      } else {
        stop("Não foi possível conectar: " + err.type, true);
      }
    });
  }

  // Confere se a imagem continua chegando. Se congelar, avisa; se ficar
  // congelada por muito tempo, reconecta.
  async function checkFrames() {
    const pc = call?.peerConnection;
    if (!pc || !lastDecodedAt) return;

    let decoded = null;
    try {
      const stats = await pc.getStats();
      stats.forEach(r => {
        if (r.type === "inbound-rtp" && r.kind === "video") decoded = r.framesDecoded || 0;
      });
    } catch (_) {}
    if (decoded === null) return;

    const now = Date.now();
    if (decoded !== lastDecoded) {
      lastDecoded = decoded;
      lastDecodedAt = now;
      if (frozen) {
        frozen = false;
        setStatus("Ao vivo");
        setMessage("Conectado. Recebendo transmissão em tempo real.");
      }
    } else if (now - lastDecodedAt > 45000) {
      retry(1000, "A imagem não voltou. Reconectando…");
    } else if (now - lastDecodedAt > 10000 && !frozen) {
      frozen = true;
      setStatus("Sem imagem");
      setMessage("A imagem parou. Aguardando a câmera voltar…");
    }
  }

  // A cada 5 s: sinal de vida para o transmissor e conferência da imagem.
  startTicker(() => {
    if (conn?.open) {
      try { conn.send({ type: "ping" }); } catch (_) {}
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
