(() => {

  const $ = id => document.getElementById(id);

  const room = roomFromUrl();

  let key = null;         // chave derivada da senha
  let topic = null;       // canal nos servidores MQTT
  let attempt = null;     // tentativa atual: { vid, links, route }
  let pc = null;          // conexão de vídeo com o transmissor
  let channel = null;     // canal para avisar que ainda estamos assistindo
  let wanted = false;     // o usuário quer assistir
  let accepted = false;   // a senha já foi aceita nesta sessão
  let streaming = false;  // o vídeo já chegou nesta tentativa
  let retryTimer = null;
  let reachTimer = null;
  let replyTimer = null;
  let lastDecoded = -1;
  let lastDecodedAt = 0;
  let frozen = false;

  if (!room || !/^[0-9a-f]{32}$/.test(room)) {
    setMessage("Link inválido. Abra o link exibido no programa transmissor.", true);
    $("connect").disabled = true;
    return;
  }

  // ---------- Utilidades ----------

  async function send(a, link, obj) {
    obj.dir = "v";
    obj.vid = a.vid;
    const c = await liveCamSeal(key, a.vid, obj);
    link.sendToHost({ v: 2, from: a.vid, c });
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
    const a = attempt;
    const [oldPc, oldChannel] = [pc, channel];
    attempt = null;
    pc = null;
    channel = null;
    streaming = false;
    clearTimeout(reachTimer);
    clearTimeout(replyTimer);
    if (a) {
      const closeAll = () => a.links.forEach(l => { try { l.close(); } catch (_) {} });
      if (a.route) {
        // Avisa o transmissor para liberar a vaga na hora.
        send(a, a.route, { t: "bye" }).catch(() => {}).finally(() => setTimeout(closeAll, 300));
      } else {
        closeAll();
      }
    }
    try { oldChannel?.close(); } catch (_) {}
    try { oldPc?.close(); } catch (_) {}
  }

  function stop(message, error = false) {
    wanted = false;
    accepted = false;
    clearTimeout(retryTimer);
    retryTimer = null;
    teardown();
    $("screen").srcObject = null;
    $("connect").disabled = false;
    $("disconnect").disabled = true;
    $("password").disabled = false;
    setStatus("Desconectado");
    if (message) setMessage(message, error);
  }

  function retry(ms, message, error = false, status = "Reconectando") {
    if (!wanted || retryTimer) return;
    teardown();
    setStatus(status);
    setMessage(message, error);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (wanted) connect();
    }, ms);
  }

  function unreachable() {
    retry(10000,
      "Não foi possível acessar os servidores de conexão. Verifique a internet deste " +
      "aparelho (redes de empresa ou escola podem bloquear). Tentando novamente…",
      true, "Sem conexão");
  }

  function noReply() {
    if (accepted) {
      retry(5000, "O transmissor não respondeu. Tentando novamente…");
    } else {
      retry(10000,
        "O transmissor não respondeu. Confira se a janela do LiveCam Transmissor está " +
        "aberta e mostrando “NO AR”. Tentando novamente…",
        true, "Aguardando transmissor");
    }
  }

  function lost() {
    if (!wanted) return;
    retry(4000, "Conexão perdida. Reconectando…");
  }

  // ---------- Conexão ----------

  function connect() {
    teardown();
    setStatus("Conectando");

    const a = { vid: randomHex(12), links: [], route: null, ready: 0 };
    attempt = a;

    const handlers = {
      onReady: link => {
        if (attempt !== a) return;
        a.ready++;
        send(a, link, { t: "hello" }).catch(() => {});
      },
      onMessage: (env, link) => {
        if (attempt === a) onEnvelope(a, env, link);
      },
      onClose: () => {
        if (attempt !== a || streaming) return;
        if (a.links.every(l => l.dead)) {
          if (a.ready === 0) unreachable();
          else if (a.route) lost();
          else noReply();
        }
      }
    };

    for (const spec of LIVECAM_SERVERS) {
      try {
        const link = makeLink(spec, { vid: a.vid, room, topic }, handlers);
        if (link) a.links.push(link);
      } catch (_) {}
    }
    for (const link of a.links.slice()) {
      try { link.start(); } catch (_) { link.dead = true; }
    }

    // Nenhum servidor respondeu.
    reachTimer = setTimeout(() => {
      if (attempt === a && a.ready === 0) unreachable();
    }, 15000);

    // Servidores ok, mas o transmissor não respondeu.
    replyTimer = setTimeout(() => {
      if (attempt === a && !streaming) {
        if (a.ready === 0) unreachable();
        else noReply();
      }
    }, 30000);
  }

  async function onEnvelope(a, env, link) {
    if (!env || env.v !== 2) return;
    if (env.denied) {
      if (!a.route) stop("Senha incorreta.", true);
      return;
    }
    if (!env.c) return;

    let msg;
    try {
      msg = await liveCamOpen(key, a.vid, env.c);
    } catch (_) {
      return;
    }
    if (attempt !== a || msg.dir !== "h" || msg.vid !== a.vid) return;

    if (msg.t === "offer") {
      if (a.route) return;            // a mesma oferta chegou por outro servidor
      a.route = link;
      accepted = true;
      setStatus("Autenticado");
      setMessage("Senha aceita. Conectando o vídeo…");
      const ice = Array.isArray(msg.ice) && msg.ice.length ? msg.ice : LIVECAM_ICE_SERVERS;
      await startVideo(a, msg.sdp, ice);

    } else if (msg.t === "full") {
      retry(30000, "Limite de cinco espectadores atingido. Tentando novamente em 30 segundos…",
            true, "Lotado");

    } else if (msg.t === "bye") {
      retry(3000, "O transmissor reiniciou. Reconectando…");
    }
  }

  async function startVideo(a, sdp, iceServers) {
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
        if (!streaming) {
          retry(5000, "A conexão direta de vídeo não foi possível nesta rede. " +
                      "Tentando novamente…", true);
        } else {
          lost();
        }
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
      if (pc !== peer || attempt !== a) return;
      await send(a, a.route, { t: "answer", sdp: peer.localDescription.sdp });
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
      clearTimeout(reachTimer);
      lastDecoded = -1;
      lastDecodedAt = Date.now();
      frozen = false;
      $("disconnect").disabled = false;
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
      setMessage("A imagem parou. Aguardando…");
    }
  }

  // A cada 5 s: sinal de vida para o transmissor e para os servidores,
  // e conferência da imagem.
  startTicker(() => {
    if (channel && channel.readyState === "open") {
      try { channel.send("ping"); } catch (_) {}
    }
    if (attempt) attempt.links.forEach(l => { try { l.ping(); } catch (_) {} });
    checkFrames();
  }, 5000);

  // ---------- Botões ----------

  $("form").addEventListener("submit", async e => {
    e.preventDefault();
    const password = $("password").value;

    if (!password) {
      setMessage("Digite a senha.", true);
      return;
    }

    $("connect").disabled = true;
    $("password").disabled = true;
    setMessage("Preparando…");
    try {
      key = await liveCamKey(password, room);
      topic = await liveCamTopic(room);
    } catch (_) {
      $("connect").disabled = false;
      $("password").disabled = false;
      setMessage("Este navegador não é compatível. Use Chrome, Edge, Safari ou Firefox atualizados.", true);
      return;
    }

    wanted = true;
    accepted = false;
    $("disconnect").disabled = false;
    setMessage("Conectando ao transmissor…");
    connect();
  });

  $("disconnect").addEventListener("click", () => stop("Desconectado."));

  window.addEventListener("pagehide", teardown);

})();
