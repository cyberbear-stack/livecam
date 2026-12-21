// Página do transmissor (roda no computador com a webcam).
(() => {
  const $ = (id) => document.getElementById(id);
  const cfg = window.CAM_CONFIG;
  const CHAVE = "webcam-pages-transmissor";
  const RESOLUCOES = { 480: [854, 480], 720: [1280, 720], 1080: [1920, 1080] };
  const TIMEOUT_ESPECTADOR = 30000; // sem sinal de vida por 30 s = saiu

  let opcoes = null;      // { senha, cameraId, micId, qualidade, auto }
  let stream = null;
  let camId = null;
  let peer = null;
  let ativo = false;
  let relogio = null;
  let ultimaTentativa = 0;
  let recuperandoMidia = false;
  const espectadores = new Map(); // peerId -> { conn, call, desde, ultimoSinal }

  // ---------- Interface ----------
  function msg(texto, tipo = "erro") {
    $("msg-config").textContent = texto;
    $("msg-config").className = "msg " + tipo;
  }
  function status(texto, tipoPonto) {
    $("status").textContent = texto;
    $("ponto").className = "ponto " + (tipoPonto || "");
    document.title = (tipoPonto === "vivo" ? "● " : "") + "Transmissor: " + texto;
  }
  function atualizarLista() {
    $("contagem").textContent = espectadores.size;
    const ul = $("lista");
    ul.innerHTML = "";
    let n = 1;
    for (const v of espectadores.values()) {
      const li = document.createElement("li");
      const estadoPc = v.call && v.call.peerConnection ? v.call.peerConnection.connectionState : "…";
      li.textContent = `Espectador ${n++}: desde ${v.desde.toLocaleTimeString("pt-BR")} (${traduzEstado(estadoPc)})`;
      ul.appendChild(li);
    }
  }
  function traduzEstado(s) {
    return { new: "iniciando", connecting: "conectando", connected: "conectado",
             disconnected: "instável", failed: "falhou", closed: "fechado" }[s] || s;
  }
  function log(...a) { console.log(new Date().toLocaleTimeString("pt-BR"), ...a); }

  // ---------- Dispositivos ----------
  async function listarDispositivos() {
    let disp = await navigator.mediaDevices.enumerateDevices();
    if (!disp.some((d) => d.label)) {
      // Sem permissão ainda: pede uma vez para conseguir os nomes
      try {
        const t = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
        t.getTracks().forEach((x) => x.stop());
        disp = await navigator.mediaDevices.enumerateDevices();
      } catch (e) {
        msg("Permita o acesso à câmera e ao microfone para continuar.");
      }
    }
    const preencher = (sel, tipo, extra) => {
      sel.innerHTML = "";
      if (extra) sel.add(new Option(extra[1], extra[0]));
      disp.filter((d) => d.kind === tipo).forEach((d, i) =>
        sel.add(new Option(d.label || `${tipo} ${i + 1}`, d.deviceId)));
    };
    preencher($("camera"), "videoinput");
    preencher($("microfone"), "audioinput", ["nenhum", "Sem áudio"]);
    if ($("microfone").options.length > 1) $("microfone").selectedIndex = 1;
  }

  async function obterMidia() {
    const [w, h] = RESOLUCOES[opcoes.qualidade] || RESOLUCOES[720];
    const s = await navigator.mediaDevices.getUserMedia({
      video: {
        deviceId: opcoes.cameraId ? { ideal: opcoes.cameraId } : undefined,
        width: { ideal: w }, height: { ideal: h }, frameRate: { ideal: 30 },
      },
      audio: opcoes.micId === "nenhum" ? false : {
        deviceId: opcoes.micId ? { ideal: opcoes.micId } : undefined,
        echoCancellation: true, noiseSuppression: true, autoGainControl: true,
      },
    });
    s.getTracks().forEach((t) => {
      t.addEventListener("ended", () => { log("Trilha encerrada:", t.kind); recuperarMidia(); });
      if (t.kind === "video") t.contentHint = "motion";
    });
    return s;
  }

  // Se a câmera/microfone cair (driver reiniciou, cabo, etc.), tenta pegar de
  // novo e troca as trilhas para todos os espectadores sem derrubar ninguém.
  async function recuperarMidia() {
    if (recuperandoMidia || !ativo) return;
    recuperandoMidia = true;
    status("Câmera indisponível. Tentando recuperar…", "aviso");
    while (ativo) {
      try {
        const novo = await obterMidia();
        const antigo = stream;
        stream = novo;
        $("previa").srcObject = novo;
        for (const v of espectadores.values()) {
          const pc = v.call && v.call.peerConnection;
          if (!pc) continue;
          for (const sender of pc.getSenders()) {
            const kind = sender.track ? sender.track.kind : null;
            const nova = kind && novo.getTracks().find((t) => t.kind === kind);
            if (nova) await sender.replaceTrack(nova).catch(() => {});
          }
        }
        antigo && antigo.getTracks().forEach((t) => t.stop());
        log("Mídia recuperada");
        break;
      } catch (e) {
        log("Falha ao recuperar mídia:", e.name);
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
    recuperandoMidia = false;
    atualizarStatus();
  }

  // ---------- Sinalização ----------
  function conectarSinalizacao() {
    ultimaTentativa = Date.now();
    if (peer && !peer.destroyed) peer.destroy();
    status("Conectando ao servidor de sinalização…", "aviso");
    peer = new Peer(camId, opcoesPeer());
    peer.on("open", () => { log("Sinalização conectada"); atualizarStatus(); });
    peer.on("connection", receberEspectador);
    peer.on("disconnected", () => { log("Sinalização desconectada"); atualizarStatus(); });
    peer.on("close", () => log("Peer destruído"));
    peer.on("error", (err) => {
      log("Erro PeerJS:", err.type, err.message);
      if (err.type === "unavailable-id") {
        status("Endereço ainda ocupado pela sessão anterior. Tentando de novo…", "aviso");
      } else if (err.type === "peer-unavailable") {
        // espectador sumiu antes de receber a chamada; nada a fazer
      } else {
        atualizarStatus();
      }
    });
  }

  function atualizarStatus() {
    if (!ativo) return;
    if (recuperandoMidia) return;
    if (peer && peer.open) status("No ar", "vivo");
    else status("Reconectando ao servidor (espectadores atuais continuam assistindo)…", "aviso");
  }

  // Executado a cada 5 s por um Worker (não sofre throttling com a tela bloqueada)
  function vigiar() {
    if (!ativo) return;
    const agora = Date.now();

    if (!peer || peer.destroyed) {
      if (agora - ultimaTentativa > 10000) conectarSinalizacao();
    } else if (peer.disconnected) {
      if (agora - ultimaTentativa > 5000) {
        ultimaTentativa = agora;
        log("Reconectando sinalização…");
        try { peer.reconnect(); } catch (e) { peer.destroy(); }
      }
    } else if (peer.open && peer.socket) {
      // batimento manual: mantém o registro vivo no servidor mesmo que os
      // timers internos do PeerJS sejam atrasados pelo navegador
      try { peer.socket.send({ type: "HEARTBEAT" }); } catch (_) {}
    }

    for (const [id, v] of espectadores) {
      const estado = v.call && v.call.peerConnection && v.call.peerConnection.connectionState;
      if (agora - v.ultimoSinal > TIMEOUT_ESPECTADOR || estado === "failed" || estado === "closed") {
        log("Removendo espectador inativo", id);
        removerEspectador(id, v);
      }
    }
    atualizarLista();
  }

  // ---------- Espectadores ----------
  function receberEspectador(conn) {
    conn.on("open", () => {
      const anterior = espectadores.get(conn.peer);
      if (anterior) removerEspectador(conn.peer, anterior);

      if (espectadores.size >= cfg.MAX_ESPECTADORES) {
        log("Recusado (lotado):", conn.peer);
        conn.send({ tipo: "lotado" });
        setTimeout(() => conn.close(), 1500);
        return;
      }

      const v = { conn, call: null, desde: new Date(), ultimoSinal: Date.now() };
      espectadores.set(conn.peer, v);
      log("Espectador conectado:", conn.peer);

      const call = peer.call(conn.peer, stream);
      v.call = call;
      call.on("close", () => removerEspectador(conn.peer, v));
      call.on("error", () => removerEspectador(conn.peer, v));
      limitarBitrate(call);
      atualizarLista();
    });
    conn.on("data", () => {
      const v = espectadores.get(conn.peer);
      if (v && v.conn === conn) v.ultimoSinal = Date.now();
    });
    conn.on("close", () => {
      const v = espectadores.get(conn.peer);
      if (v && v.conn === conn) removerEspectador(conn.peer, v);
    });
    conn.on("error", () => {});
  }

  function removerEspectador(id, v) {
    if (espectadores.get(id) !== v) return;
    espectadores.delete(id);
    try { v.call && v.call.close(); } catch (_) {}
    try { v.conn.close(); } catch (_) {}
    log("Espectador saiu:", id);
    atualizarLista();
  }

  function limitarBitrate(call) {
    const pc = call.peerConnection;
    if (!pc) return;
    const aplicar = () => {
      for (const sender of pc.getSenders()) {
        if (!sender.track || sender.track.kind !== "video") continue;
        const p = sender.getParameters();
        if (!p.encodings || !p.encodings.length) p.encodings = [{}];
        p.encodings[0].maxBitrate = cfg.BITRATE_MAX_VIDEO;
        sender.setParameters(p).catch((e) => log("setParameters:", e.message));
      }
    };
    pc.addEventListener("connectionstatechange", () => {
      if (pc.connectionState === "connected") aplicar();
      atualizarLista();
    });
  }

  // ---------- Iniciar / parar ----------
  async function iniciar() {
    $("btn-iniciar").disabled = true;
    msg("Abrindo câmera…", "aviso");
    try {
      stream = await obterMidia();
    } catch (e) {
      $("btn-iniciar").disabled = false;
      msg("Não foi possível abrir a câmera/microfone: " + e.name + ". Verifique se outro programa está usando a câmera.");
      return false;
    }
    camId = await derivarIdCamera(opcoes.senha);
    ativo = true;
    $("form-config").classList.add("oculto");
    $("painel").classList.remove("oculto");
    $("previa").srcObject = stream;
    conectarSinalizacao();
    relogio = criarRelogio(5000, vigiar);
    atualizarLista();
    return true;
  }

  function parar() {
    ativo = false;
    relogio && relogio.terminate();
    for (const [id, v] of espectadores) removerEspectador(id, v);
    try { peer && peer.destroy(); } catch (_) {}
    peer = null;
    stream && stream.getTracks().forEach((t) => t.stop());
    stream = null;
    $("painel").classList.add("oculto");
    $("form-config").classList.remove("oculto");
    $("btn-iniciar").disabled = false;
    msg("Transmissão parada.", "aviso");
  }

  $("form-config").addEventListener("submit", async (e) => {
    e.preventDefault();
    opcoes = {
      senha: $("senha").value,
      cameraId: $("camera").value,
      micId: $("microfone").value,
      qualidade: $("qualidade").value,
      auto: $("auto").checked,
    };
    if (await iniciar()) {
      if (opcoes.auto) localStorage.setItem(CHAVE, JSON.stringify(opcoes));
      else localStorage.removeItem(CHAVE);
    }
  });

  $("btn-parar").onclick = () => {
    if (confirm("Parar a transmissão? Ninguém conseguirá assistir até você iniciar de novo.")) parar();
  };
  $("esquecer").onclick = (e) => {
    e.preventDefault();
    localStorage.removeItem(CHAVE);
    alert("Senha esquecida. Na próxima vez será preciso digitá-la de novo.");
  };

  // Avisa antes de fechar a janela sem querer
  window.addEventListener("beforeunload", (e) => {
    if (ativo) { e.preventDefault(); e.returnValue = ""; }
  });

  // ---------- Início ----------
  (async () => {
    const link = new URL("./", location.href).href;
    $("link-espectador").textContent = link;
    $("link-espectador").href = link;

    if (!window.isSecureContext || !navigator.mediaDevices) {
      msg("Abra esta página por https:// (ex.: pelo endereço do GitHub Pages).");
      $("btn-iniciar").disabled = true;
      return;
    }

    let salvas = null;
    try { salvas = JSON.parse(localStorage.getItem(CHAVE)); } catch (_) {}

    await listarDispositivos();

    if (salvas && salvas.auto && salvas.senha) {
      $("senha").value = salvas.senha;
      if (salvas.cameraId) $("camera").value = salvas.cameraId;
      if (salvas.micId) $("microfone").value = salvas.micId;
      $("qualidade").value = salvas.qualidade || "720";
      opcoes = salvas;
      // Tenta iniciar; se a câmera ainda não estiver pronta (logo após ligar o PC), insiste
      for (let i = 0; i < 60; i++) {
        if (await iniciar()) break;
        msg("Câmera ainda não disponível, nova tentativa em 10 s…", "aviso");
        await new Promise((r) => setTimeout(r, 10000));
      }
    }
  })();
})();
