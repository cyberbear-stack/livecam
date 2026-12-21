(() => {

  const $ = id => document.getElementById(id);

  const MAX_VIEWERS = 5;

  let peer = null;
  let stream = null;
  let room = null;
  let hostKey = null;
  let live = false;
  let ticker = null;
  let lastAttempt = 0;
  let cameraId = "";
  let micEnabled = true;

  // Proteções contra o bloqueio de tela
  let audioCtx = null;
  let wakeLock = null;
  let releaseWebLock = null;

  // Saúde da mídia
  let lastTick = 0;
  let recovering = false;
  let lastRecover = 0;
  let lastFrames = -1;
  let lastFrameAt = 0;

  // peerId -> { conn, call, authenticated, nonce, since, lastSeen }
  const viewers = new Map();

  startLiveClock("clock");

  // ---------- Registro de eventos (só na memória desta aba) ----------

  const logLines = [];

  function log(text) {
    const time = new Date().toLocaleTimeString("pt-BR", { hour12: false });
    logLines.unshift(`${time}  ${text}`);
    if (logLines.length > 300) logLines.pop();
    $("log").textContent = logLines.join("\n");
  }

  // ---------- Link fixo ----------

  // O link fica fixo neste navegador: se a aba for recarregada,
  // os espectadores continuam usando o mesmo endereço.
  function stableRoom() {
    const fromUrl = new URLSearchParams(location.search).get("room");
    if (fromUrl && /^[0-9a-f]{32}$/.test(fromUrl)) {
      localStorage.setItem("livecam-room", fromUrl);
    }
    let id = localStorage.getItem("livecam-room");
    if (!id) {
      id = randomRoomId();
      localStorage.setItem("livecam-room", id);
    }
    return id;
  }

  function viewerUrl() {
    const url = new URL("viewer.html", location.href);
    url.search = "";
    url.searchParams.set("room", stableRoom());
    return url.toString();
  }

  function watching() {
    let n = 0;
    viewers.forEach(v => { if (v.authenticated) n++; });
    return n;
  }

  function updateCount() {
    $("count").textContent = `${watching()} / ${MAX_VIEWERS}`;
  }

  function refreshStatus() {
    if (!live) return;
    if (recovering) return;
    if (peer && peer.open) {
      setStatus("Transmitindo");
      setMessage("Transmissão ativa. Compartilhe o link e a senha.");
    } else {
      setStatus("Reconectando");
      setMessage("Reconectando ao servidor… Quem já está assistindo continua vendo.");
    }
  }

  async function loadCameras() {
    try {
      const select = $("camera");
      const current = select.value;
      const devices = await navigator.mediaDevices.enumerateDevices();
      select.length = 1; // mantém "Câmera padrão"
      devices
        .filter(d => d.kind === "videoinput" && d.deviceId)
        .forEach((d, i) => {
          const option = document.createElement("option");
          option.value = d.deviceId;
          option.textContent = d.label || `Câmera ${i + 1}`;
          select.append(option);
        });
      select.value = current;
      if (select.value !== current) select.value = "";
    } catch (_) {}
  }

  // ---------- Proteções contra o bloqueio de tela ----------

  // 1) Um som contínuo, baixo demais para ser ouvido. Para o navegador, a aba
  //    passa a "tocar áudio": ela não é pausada nem congelada, e o Windows não
  //    entra em suspensão enquanto ela estiver tocando.
  // 2) Uma "trava" (Web Lock): o navegador não congela abas que seguram uma.
  // 3) Wake Lock: impede que a tela/PC durmam enquanto a página está visível.
  function startKeepAlive() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      audioCtx = new Ctx();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.frequency.value = 25;
      gain.gain.value = 0.003;
      osc.connect(gain).connect(audioCtx.destination);
      osc.start();
      audioCtx.onstatechange = () => log("Áudio de manutenção: " + audioCtx?.state);
    } catch (e) {
      log("Áudio de manutenção indisponível: " + e.message);
    }

    if (navigator.locks) {
      navigator.locks.request("livecam-transmissor", () =>
        new Promise(resolve => { releaseWebLock = resolve; })
      ).catch(() => {});
    }

    requestWakeLock();
  }

  async function requestWakeLock() {
    if (!live || !navigator.wakeLock || document.hidden || wakeLock) return;
    try {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => { wakeLock = null; });
    } catch (_) {}
  }

  function stopKeepAlive() {
    try { audioCtx?.close(); } catch (_) {}
    audioCtx = null;
    releaseWebLock?.();
    releaseWebLock = null;
    try { wakeLock?.release(); } catch (_) {}
    wakeLock = null;
  }

  // ---------- Câmera e microfone ----------

  function videoConstraints(exact) {
    return {
      deviceId: cameraId ? (exact ? { exact: cameraId } : { ideal: cameraId }) : undefined,
      width: { ideal: 1280 },
      height: { ideal: 720 }
    };
  }

  function trackName(track) {
    return track.kind === "video" ? "Câmera" : "Microfone";
  }

  function watchTrack(track) {
    track.addEventListener("mute", () => {
      track._mutedAt = Date.now();
      log(`${trackName(track)} parou de enviar sinal`);
    });
    track.addEventListener("unmute", () => {
      track._mutedAt = 0;
      log(`${trackName(track)} voltou a enviar sinal`);
    });
    track.addEventListener("ended", () => {
      log(`${trackName(track)} foi desligada pelo sistema`);
    });
  }

  async function getFreshTrack(kind) {
    if (kind === "audio") {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      return s.getAudioTracks()[0];
    }
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: videoConstraints(true) });
      return s.getVideoTracks()[0];
    } catch (e) {
      if (e.name !== "OverconstrainedError" && e.name !== "NotFoundError") throw e;
      const s = await navigator.mediaDevices.getUserMedia({ video: videoConstraints(false) });
      return s.getVideoTracks()[0];
    }
  }

  // Troca a câmera (ou o microfone) por uma nova, sem derrubar os espectadores.
  async function recover(kind, reason) {
    const now = Date.now();
    if (recovering || now - lastRecover < 8000) return;
    recovering = true;
    lastRecover = now;

    const label = kind === "video" ? "câmera" : "microfone";
    log(`Reativando ${label}: ${reason}`);
    setStatus(kind === "video" ? "Reativando câmera" : "Reativando microfone");
    setMessage(`Reativando ${label} automaticamente…`);

    const old = kind === "video" ? stream.getVideoTracks()[0] : stream.getAudioTracks()[0];

    let fresh;
    try {
      fresh = await getFreshTrack(kind);
    } catch (e) {
      log(`Não foi possível reativar a ${label} agora (${e.name}). Nova tentativa em instantes.`);
      // Se a câmera estiver "presa", libera a antiga para a próxima tentativa.
      if (old && (e.name === "NotReadableError" || e.name === "AbortError")) old.stop();
      recovering = false;
      return;
    }

    if (!live) {
      fresh.stop();
      recovering = false;
      return;
    }

    if (old) {
      stream.removeTrack(old);
      old.stop();
    }
    stream.addTrack(fresh);
    watchTrack(fresh);
    if (kind === "audio") fresh.enabled = micEnabled;

    for (const v of viewers.values()) {
      const pc = v.call?.peerConnection;
      if (!pc) continue;
      for (const t of pc.getTransceivers()) {
        if (t.receiver.track?.kind === kind) {
          await t.sender.replaceTrack(fresh).catch(() => {});
        }
      }
    }

    if (kind === "video") {
      $("preview").srcObject = null;
      $("preview").srcObject = stream;
      lastFrameAt = Date.now();
    }

    log(`${label[0].toUpperCase() + label.slice(1)} reativada com sucesso`);
    recovering = false;
    refreshStatus();
  }

  // Quantos quadros de vídeo já saíram para os espectadores conectados.
  async function framesSent() {
    let total = null;
    for (const v of viewers.values()) {
      const pc = v.call?.peerConnection;
      if (!pc || pc.connectionState !== "connected") continue;
      try {
        const stats = await pc.getStats();
        stats.forEach(r => {
          if (r.type === "outbound-rtp" && r.kind === "video") {
            total = (total || 0) + (r.framesEncoded || 0);
          }
        });
      } catch (_) {}
    }
    return total;
  }

  async function checkMedia(now) {
    if (!stream || recovering) return;

    const video = stream.getVideoTracks()[0];
    const audio = stream.getAudioTracks()[0];

    if (!video || video.readyState === "ended") {
      return recover("video", "a câmera foi encerrada");
    }
    if (video.muted && video._mutedAt && now - video._mutedAt > 8000) {
      return recover("video", "a câmera está sem imagem há mais de 8 s");
    }
    if (audio && audio.readyState === "ended") {
      return recover("audio", "o microfone foi encerrado");
    }

    // Com espectadores conectados: confere se os quadros continuam saindo.
    const frames = await framesSent();
    if (frames === null || frames !== lastFrames) {
      lastFrames = frames === null ? -1 : frames;
      lastFrameAt = now;
    } else if (now - lastFrameAt > 12000) {
      lastFrameAt = now;
      return recover("video", "nenhuma imagem enviada nos últimos 12 s");
    }
  }

  // ---------- Espectadores ----------

  function removeViewer(id, record) {
    if (viewers.get(id) !== record) return;
    viewers.delete(id);
    try { record.call?.close(); } catch (_) {}
    try { record.conn.close(); } catch (_) {}
    if (record.authenticated) log(`Espectador saiu (${watching()} assistindo)`);
    updateCount();
  }

  function onViewer(conn) {
    const old = viewers.get(conn.peer);
    if (old) removeViewer(conn.peer, old);

    const record = {
      conn,
      call: null,
      authenticated: false,
      nonce: null,
      since: Date.now(),
      lastSeen: Date.now()
    };
    viewers.set(conn.peer, record);

    conn.on("open", () => {
      record.nonce = randomNonce();
      conn.send({ type: "challenge", nonce: record.nonce });
    });

    conn.on("data", async data => {
      if (!data || viewers.get(conn.peer) !== record) return;
      record.lastSeen = Date.now();

      if (data.type !== "proof" || record.authenticated || !record.nonce) return;

      // Uma tentativa por desafio, sempre com o desafio gerado aqui.
      const nonce = record.nonce;
      record.nonce = null;

      let valid = false;
      try {
        valid = await crypto.subtle.verify(
          "HMAC", hostKey, fromBase64(data.proof), fromBase64(nonce)
        );
      } catch (_) {}

      if (!valid) {
        log("Tentativa com senha incorreta recusada");
        conn.send({ type: "denied" });
        setTimeout(() => removeViewer(conn.peer, record), 1000);
        return;
      }

      if (watching() >= MAX_VIEWERS) {
        log("Espectador recusado: limite de 5 atingido");
        conn.send({ type: "full" });
        setTimeout(() => removeViewer(conn.peer, record), 1000);
        return;
      }

      record.authenticated = true;
      conn.send({ type: "accepted" });

      record.call = peer.call(conn.peer, stream);
      record.call.on("close", () => removeViewer(conn.peer, record));
      record.call.on("error", () => removeViewer(conn.peer, record));

      log(`Espectador entrou (${watching()} assistindo)`);
      updateCount();
    });

    conn.on("close", () => removeViewer(conn.peer, record));
    conn.on("error", () => removeViewer(conn.peer, record));
  }

  // ---------- Servidor de sinalização ----------

  function connectPeer() {
    lastAttempt = Date.now();

    const old = peer;
    peer = null;
    if (old && !old.destroyed) old.destroy();

    const p = new Peer("livecam-" + room, LIVECAM_PEER_OPTIONS);
    peer = p;

    p.on("open", () => {
      if (peer !== p) return;
      $("shareUrl").value = viewerUrl();
      $("shareBox").classList.remove("hidden");
      log("Conectado ao servidor de sinalização");
      refreshStatus();
    });

    p.on("connection", onViewer);

    p.on("disconnected", () => {
      if (peer !== p || !live) return;
      log("Conexão com o servidor de sinalização caiu; reconectando");
      refreshStatus();
    });

    p.on("error", err => {
      if (peer !== p || !live) return;
      if (err.type === "peer-unavailable") return; // espectador saiu
      log("Erro de conexão: " + err.type);
      if (err.type === "unavailable-id") {
        setMessage("O link ainda está preso à sessão anterior. Tentando de novo em instantes…");
      } else {
        setMessage("Problema de conexão (" + err.type + "). Tentando de novo…", true);
      }
    });
  }

  // Roda a cada 5 s num Worker, mesmo com o computador bloqueado.
  async function watchdog() {
    if (!live) return;
    const now = Date.now();

    if (lastTick && now - lastTick > 15000) {
      log(`A página ficou ${Math.round((now - lastTick) / 1000)} s parada (pausada pelo navegador ou pelo Windows)`);
    }
    lastTick = now;

    // Mantém o áudio de manutenção tocando.
    if (audioCtx && audioCtx.state !== "running" && audioCtx.state !== "closed") {
      audioCtx.resume().catch(() => {});
    }

    // Servidor de sinalização
    if (!peer || peer.destroyed) {
      if (now - lastAttempt > 8000) connectPeer();
    } else if (peer.disconnected) {
      if (now - lastAttempt > 5000) {
        lastAttempt = now;
        try { peer.reconnect(); } catch (_) { peer.destroy(); }
      }
    } else if (peer.open && peer.socket) {
      try { peer.socket.send({ type: "HEARTBEAT" }); } catch (_) {}
    }

    // Espectadores que sumiram
    viewers.forEach((v, id) => {
      const state = v.call?.peerConnection?.connectionState;
      const stale = v.authenticated
        ? now - v.lastSeen > 30000   // espectador manda sinal a cada 5 s
        : now - v.since > 20000;     // não autenticou a tempo
      if (stale || state === "failed" || state === "closed") {
        removeViewer(id, v);
      }
    });

    // Câmera e microfone
    await checkMedia(now);
  }

  // ---------- Iniciar / encerrar ----------

  function cleanup() {
    live = false;
    log("Transmissão encerrada");

    if (ticker) {
      ticker.terminate();
      ticker = null;
    }

    stopKeepAlive();

    viewers.forEach((v, id) => removeViewer(id, v));
    updateCount();

    if (peer) {
      const old = peer;
      peer = null;
      old.destroy();
    }

    if (stream) {
      stream.getTracks().forEach(track => track.stop());
      stream = null;
    }

    $("preview").srcObject = null;
    $("start").disabled = false;
    $("stop").disabled = true;
    $("password").disabled = false;
    $("camera").disabled = false;
    $("micToggle").disabled = true;
    $("micToggle").textContent = "Silenciar microfone";
    $("shareBox").classList.add("hidden");

    setStatus("Encerrado");
    setMessage("Transmissão encerrada.");
  }

  $("start").addEventListener("click", async () => {
    const password = $("password").value;

    if (password.length < 8) {
      setMessage("Use uma senha com pelo menos 8 caracteres.", true);
      return;
    }

    $("start").disabled = true;
    setMessage("Solicitando acesso à câmera e ao microfone...");

    // Precisa ser iniciado aqui, no clique, para o navegador permitir o áudio.
    live = true;
    startKeepAlive();

    try {
      cameraId = $("camera").value;

      stream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraints(true),
        audio: true
      });

      stream.getTracks().forEach(watchTrack);
      $("preview").srcObject = stream;

      const audioTrack = stream.getAudioTracks()[0];
      $("micToggle").disabled = !audioTrack;
      micEnabled = true;
      if (audioTrack) {
        audioTrack.enabled = true;
        $("micToggle").textContent = "Silenciar microfone";
      }

      // Agora que há permissão, mostra os nomes das câmeras.
      loadCameras();

      room = stableRoom();
      hostKey = await deriveLiveCamKey(password, room);

      $("stop").disabled = false;
      $("password").disabled = true;
      $("camera").disabled = true;
      setStatus("Conectando");
      setMessage("Conectando ao servidor...");
      log("Transmissão iniciada");

      lastTick = 0;
      lastFrames = -1;
      lastFrameAt = Date.now();
      connectPeer();
      ticker = startTicker(watchdog, 5000);

    } catch (err) {
      live = false;
      stopKeepAlive();
      if (stream) {
        stream.getTracks().forEach(track => track.stop());
        stream = null;
      }
      $("preview").srcObject = null;
      $("start").disabled = false;
      $("micToggle").disabled = true;
      setStatus("Erro");
      setMessage("Não foi possível iniciar: " + (err.message || err.name), true);
    }
  });

  // Controle de áudio durante a transmissão.
  $("micToggle").addEventListener("click", () => {
    const audioTrack = stream?.getAudioTracks()[0];
    if (!audioTrack) return;

    micEnabled = !micEnabled;
    audioTrack.enabled = micEnabled;

    if (micEnabled) {
      $("micToggle").textContent = "Silenciar microfone";
      setMessage("Microfone ativado.");
    } else {
      $("micToggle").textContent = "Ativar microfone";
      setMessage("Microfone silenciado.");
    }
  });

  $("stop").addEventListener("click", cleanup);

  async function copyText(text, button) {
    try {
      await navigator.clipboard.writeText(text);
    } catch (_) {
      const area = document.createElement("textarea");
      area.value = text;
      document.body.append(area);
      area.select();
      document.execCommand("copy");
      area.remove();
    }
    const original = button.textContent;
    button.textContent = "Copiado";
    setTimeout(() => { button.textContent = original; }, 1500);
  }

  $("copy").addEventListener("click", () => copyText($("shareUrl").value, $("copy")));
  $("copyLog").addEventListener("click", () => copyText(logLines.join("\n"), $("copyLog")));

  // ---------- Atalho para Windows ----------

  // Gera um atalho que abre esta página numa janela própria do Chrome/Edge,
  // com as opções que impedem o navegador de pausar a página quando o
  // Windows é bloqueado.
  $("launcher").addEventListener("click", () => {
    const hostUrl = new URL("host.html", location.href);
    hostUrl.search = "";
    hostUrl.searchParams.set("room", stableRoom());

    const lines = [
      "@echo off",
      "rem LiveCam - abre o transmissor protegido contra o bloqueio de tela",
      `set "URL=${hostUrl}"`,
      `set "PERFIL=%LOCALAPPDATA%\\LiveCam"`,
      `set "NAV="`,
      `if exist "%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe" set "NAV=%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe"`,
      `if not defined NAV if exist "%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe" set "NAV=%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe"`,
      `if not defined NAV if exist "%LOCALAPPDATA%\\Google\\Chrome\\Application\\chrome.exe" set "NAV=%LOCALAPPDATA%\\Google\\Chrome\\Application\\chrome.exe"`,
      `if not defined NAV if exist "%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe" set "NAV=%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe"`,
      `if not defined NAV if exist "%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe" set "NAV=%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe"`,
      `if not defined NAV (`,
      `  echo Chrome ou Edge nao encontrado.`,
      `  pause`,
      `  exit /b 1`,
      `)`,
      `start "" "%NAV%" --user-data-dir="%PERFIL%" --app="%URL%" --no-first-run --no-default-browser-check --autoplay-policy=no-user-gesture-required --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --disable-background-media-suspend --disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling`,
      ""
    ];

    const blob = new Blob([lines.join("\r\n")], { type: "application/octet-stream" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "LiveCam-transmitir.bat";
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  });

  // ---------- Eventos da página ----------

  document.addEventListener("visibilitychange", () => {
    if (!live) return;
    if (document.hidden) {
      log("Página ficou oculta (tela bloqueada ou janela minimizada)");
    } else {
      log("Página visível novamente");
      requestWakeLock();
    }
  });
  document.addEventListener("resume", () => live && log("O navegador havia congelado a página; retomada"));
  window.addEventListener("offline", () => live && log("Computador ficou sem internet"));
  window.addEventListener("online", () => live && log("Internet voltou"));

  // Pede confirmação antes de fechar a aba sem querer.
  window.addEventListener("beforeunload", e => {
    if (live) {
      e.preventDefault();
      e.returnValue = "";
    }
  });

  window.addEventListener("pagehide", () => {
    if (peer) peer.destroy();
    if (stream) stream.getTracks().forEach(track => track.stop());
  });

  loadCameras();

})();
