// Página do espectador.
(() => {
  const $ = (id) => document.getElementById(id);
  const video = $("video");

  let camId = null;
  let peer = null;
  let conn = null;
  let chamada = null;
  let jaAssistiu = false;   // já recebeu vídeo nesta sessão?
  let timerReconexao = null;
  let timerSemResposta = null;

  // ---------- Interface ----------
  function msgSenha(texto, tipo = "erro") {
    $("msg").textContent = texto;
    $("msg").className = "msg " + tipo;
  }
  function estado(texto, tipoPonto) {
    $("estado-texto").textContent = texto;
    $("ponto").className = "ponto " + (tipoPonto || "");
  }
  function avisoCentral(texto) {
    const el = $("aviso-central");
    el.textContent = texto || "";
    el.classList.toggle("oculto", !texto);
  }
  function mostrarPlayer(sim) {
    $("player").classList.toggle("oculto", !sim);
    $("tela-senha").classList.toggle("oculto", sim);
  }
  function atualizarBotaoSom() {
    $("btn-som").textContent = video.muted ? "Ativar som" : "Silenciar";
  }

  // Esconde a barra após alguns segundos sem mexer o mouse
  let timerBarra;
  function mexeu() {
    $("player").classList.remove("inativo");
    clearTimeout(timerBarra);
    timerBarra = setTimeout(() => $("player").classList.add("inativo"), 3500);
  }
  ["mousemove", "touchstart", "click"].forEach((ev) => $("player").addEventListener(ev, mexeu));

  $("btn-som").onclick = () => {
    video.muted = !video.muted;
    video.play().catch(() => {});
    atualizarBotaoSom();
  };
  $("btn-tela").onclick = () => {
    const el = $("player");
    if (document.fullscreenElement) document.exitFullscreen();
    else if (el.requestFullscreen) el.requestFullscreen();
    else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen(); // iPhone
  };
  $("btn-sair").onclick = () => {
    sessionStorage.removeItem("cam-senha");
    encerrar();
    jaAssistiu = false;
    mostrarPlayer(false);
    msgSenha("");
    $("senha").value = "";
    $("senha").focus();
  };

  // ---------- Conexão ----------
  function encerrar() {
    clearTimeout(timerReconexao);
    clearTimeout(timerSemResposta);
    timerReconexao = timerSemResposta = null;
    try { chamada && chamada.close(); } catch (_) {}
    try { conn && conn.close(); } catch (_) {}
    try { peer && peer.destroy(); } catch (_) {}
    chamada = conn = peer = null;
  }

  function reconectarEm(ms, texto) {
    if (timerReconexao) return;
    encerrar();
    estado(texto || "Reconectando…", "aviso");
    avisoCentral(texto || "Conexão perdida. Reconectando…");
    timerReconexao = setTimeout(() => { timerReconexao = null; conectar(); }, ms);
  }

  function falhaInicial(texto) {
    encerrar();
    sessionStorage.removeItem("cam-senha");
    mostrarPlayer(false);
    $("btn-entrar").disabled = false;
    msgSenha(texto);
  }

  function conectar() {
    encerrar();
    estado("Conectando…", "aviso");
    peer = new Peer(opcoesPeer());

    peer.on("open", () => {
      conn = peer.connect(camId, { reliable: true });
      conn.on("open", () => {
        estado("Conectado, aguardando vídeo…", "aviso");
      });
      conn.on("data", (m) => {
        if (m && m.tipo === "lotado") {
          const t = `Limite de ${window.CAM_CONFIG.MAX_ESPECTADORES} espectadores atingido. Tentando de novo em 30 s…`;
          if (!jaAssistiu) mostrarPlayer(true);
          reconectarEm(30000, t);
        }
      });
      conn.on("close", () => perdeuConexao());
      conn.on("error", () => perdeuConexao());
    });

    peer.on("call", (c) => {
      if (c.peer !== camId) { c.close(); return; } // só aceita vídeo da câmera
      chamada = c;
      c.answer();
      c.on("stream", (s) => {
        clearTimeout(timerSemResposta);
        jaAssistiu = true;
        mostrarPlayer(true);
        avisoCentral("");
        estado("Ao vivo", "vivo");
        if (video.srcObject !== s) video.srcObject = s;
        video.muted = false;
        video.play().catch(() => {
          // Navegador bloqueou áudio automático: toca mudo e pede um toque
          video.muted = true;
          video.play().catch(() => {});
          atualizarBotaoSom();
        });
        atualizarBotaoSom();
        mexeu();
      });
      c.on("close", () => perdeuConexao());
      c.on("error", () => perdeuConexao());
      const pc = c.peerConnection;
      if (pc) {
        pc.addEventListener("connectionstatechange", () => {
          if (pc.connectionState === "failed") perdeuConexao();
          if (pc.connectionState === "disconnected") estado("Sinal instável…", "aviso");
          if (pc.connectionState === "connected" && jaAssistiu) estado("Ao vivo", "vivo");
        });
      }
    });

    peer.on("error", (err) => {
      console.warn("PeerJS:", err.type, err);
      if (err.type === "peer-unavailable") {
        if (!jaAssistiu) falhaInicial("Senha incorreta ou câmera desligada no momento.");
        else reconectarEm(5000, "Câmera fora do ar. Tentando novamente…");
      } else if (!jaAssistiu) {
        falhaInicial("Não foi possível conectar (" + err.type + "). Verifique sua internet.");
      } else {
        reconectarEm(5000);
      }
    });

    // Se em 25 s não chegou vídeo, tenta outra vez
    timerSemResposta = setTimeout(() => {
      if (!jaAssistiu) falhaInicial("A câmera não respondeu. Tente novamente em instantes.");
      else reconectarEm(3000);
    }, 25000);
  }

  function perdeuConexao() {
    if (!peer) return;
    if (!jaAssistiu) return; // tratado pelos erros/timeout iniciais
    reconectarEm(4000);
  }

  // Sinal de vida para a câmera saber que ainda estamos assistindo.
  // Roda num Worker para não ser atrasado quando a aba fica em segundo plano.
  criarRelogio(5000, () => {
    if (conn && conn.open) { try { conn.send({ tipo: "ping" }); } catch (_) {} }
  });

  async function entrar(senha) {
    $("btn-entrar").disabled = true;
    msgSenha("Verificando…", "aviso");
    camId = await derivarIdCamera(senha);
    sessionStorage.setItem("cam-senha", senha);
    mostrarPlayer(true);
    avisoCentral("Conectando à câmera…");
    conectar();
  }

  $("form-senha").addEventListener("submit", (e) => {
    e.preventDefault();
    const s = $("senha").value;
    if (s) entrar(s).catch((err) => falhaInicial("Erro: " + err.message));
  });

  window.addEventListener("pagehide", encerrar);

  if (!window.isSecureContext || !crypto.subtle) {
    msgSenha("Abra esta página por https://");
  } else {
    const salva = sessionStorage.getItem("cam-senha");
    if (salva) entrar(salva).catch(() => {});
  }
})();
