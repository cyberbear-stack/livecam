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

  // peerId -> { conn, call, authenticated, nonce, since, lastSeen }
  const viewers = new Map();

  startLiveClock("clock");

  // O link fica fixo neste navegador: se a aba for recarregada,
  // os espectadores continuam usando o mesmo endereço.
  function stableRoom() {
    let id = localStorage.getItem("livecam-room");
    if (!id) {
      id = randomRoomId();
      localStorage.setItem("livecam-room", id);
    }
    return id;
  }

  function watching() {
    let n = 0;
    viewers.forEach(v => { if (v.authenticated) n++; });
    return n;
  }

  function updateCount() {
    $("count").textContent = `${watching()} / ${MAX_VIEWERS}`;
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

  // ---------- Espectadores ----------

  function removeViewer(id, record) {
    if (viewers.get(id) !== record) return;
    viewers.delete(id);
    try { record.call?.close(); } catch (_) {}
    try { record.conn.close(); } catch (_) {}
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
        conn.send({ type: "denied" });
        setTimeout(() => removeViewer(conn.peer, record), 1000);
        return;
      }

      if (watching() >= MAX_VIEWERS) {
        conn.send({ type: "full" });
        setTimeout(() => removeViewer(conn.peer, record), 1000);
        return;
      }

      record.authenticated = true;
      conn.send({ type: "accepted" });

      record.call = peer.call(conn.peer, stream);
      record.call.on("close", () => removeViewer(conn.peer, record));
      record.call.on("error", () => removeViewer(conn.peer, record));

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
      const url = new URL("viewer.html", location.href);
      url.searchParams.set("room", room);
      $("shareUrl").value = url.toString();
      $("shareBox").classList.remove("hidden");

      setStatus("Transmitindo");
      setMessage("Transmissão ativa. Compartilhe o link e a senha.");
    });

    p.on("connection", onViewer);

    p.on("disconnected", () => {
      if (peer !== p || !live) return;
      setStatus("Reconectando");
      setMessage("Reconectando ao servidor… Quem já está assistindo continua vendo.");
    });

    p.on("error", err => {
      if (peer !== p || !live) return;
      if (err.type === "peer-unavailable") return; // espectador saiu
      if (err.type === "unavailable-id") {
        setMessage("O link ainda está preso à sessão anterior. Tentando de novo em instantes…");
      } else {
        setMessage("Problema de conexão (" + err.type + "). Tentando de novo…", true);
      }
    });
  }

  // Roda a cada 5 s, mesmo com o computador bloqueado:
  // mantém a conexão com o servidor e remove espectadores que sumiram.
  function watchdog() {
    if (!live) return;
    const now = Date.now();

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

    viewers.forEach((v, id) => {
      const state = v.call?.peerConnection?.connectionState;
      const stale = v.authenticated
        ? now - v.lastSeen > 30000   // espectador manda sinal a cada 5 s
        : now - v.since > 20000;     // não autenticou a tempo
      if (stale || state === "failed" || state === "closed") {
        removeViewer(id, v);
      }
    });
  }

  // ---------- Iniciar / encerrar ----------

  function cleanup() {
    live = false;

    if (ticker) {
      ticker.terminate();
      ticker = null;
    }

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

    try {
      const deviceId = $("camera").value;

      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          deviceId: deviceId ? { exact: deviceId } : undefined,
          width: { ideal: 1280 },
          height: { ideal: 720 }
        },
        audio: true
      });

      $("preview").srcObject = stream;

      const videoTrack = stream.getVideoTracks()[0];
      videoTrack.addEventListener("ended", () => {
        setStatus("Câmera desconectada");
        setMessage("A câmera parou de responder. Encerre e inicie a transmissão de novo.", true);
      });

      const audioTrack = stream.getAudioTracks()[0];
      $("micToggle").disabled = !audioTrack;
      if (audioTrack) {
        audioTrack.enabled = true;
        $("micToggle").textContent = "Silenciar microfone";
      }

      // Agora que há permissão, mostra os nomes das câmeras.
      loadCameras();

      room = stableRoom();
      hostKey = await deriveLiveCamKey(password, room);

      live = true;
      $("stop").disabled = false;
      $("password").disabled = true;
      $("camera").disabled = true;
      setStatus("Conectando");
      setMessage("Conectando ao servidor...");

      connectPeer();
      ticker = startTicker(watchdog, 5000);

    } catch (err) {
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

    audioTrack.enabled = !audioTrack.enabled;

    if (audioTrack.enabled) {
      $("micToggle").textContent = "Silenciar microfone";
      setMessage("Microfone ativado.");
    } else {
      $("micToggle").textContent = "Ativar microfone";
      setMessage("Microfone silenciado.");
    }
  });

  $("stop").addEventListener("click", cleanup);

  $("copy").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText($("shareUrl").value);
    } catch (_) {
      $("shareUrl").select();
      document.execCommand("copy");
    }
    $("copy").textContent = "Copiado";
    setTimeout(() => { $("copy").textContent = "Copiar"; }, 1500);
  });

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
