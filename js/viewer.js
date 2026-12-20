
(() => {

  const $ = id => document.getElementById(id);

  const room = roomFromUrl();

  let peer = null;
  let conn = null;
  let call = null;
  let clockTimer = null;

  if (!room) {

    setMessage(
      "Link inválido: identificador da sala ausente.",
      true
    );

    $("connect").disabled = true;

    return;
  }

  function disconnect() {

    try {

      call?.close();
      conn?.close();
      peer?.destroy();

    } catch (_) {}

    call = null;
    conn = null;
    peer = null;

    $("screen").srcObject = null;

    $("clock").classList.add("hidden");

    if (clockTimer) {
      clearInterval(clockTimer);
      clockTimer = null;
    }

    $("connect").disabled = false;
    $("disconnect").disabled = true;

    setStatus("Desconectado");

  }

  $("connect").addEventListener("click", () => {

    const password = $("password").value;

    if (!password) {

      setMessage("Digite a senha.", true);

      return;
    }

    $("connect").disabled = true;

    setMessage("Conectando ao transmissor...");

    setStatus("Conectando");

    peer = new Peer(undefined, { debug: 1 });

    peer.on("open", () => {

      conn = peer.connect(
        "livecam-" + room,
        { reliable: true }
      );

      conn.on("data", async data => {

        if (data.type === "challenge") {

          try {

            const proof = await liveCamProof(
              password,
              room,
              data.nonce
            );

            conn.send({
              type: "proof",
              proof,
              nonce: data.nonce
            });

          } catch (_) {

            setMessage(
              "Falha na autenticação.",
              true
            );

            disconnect();

          }

        } else if (data.type === "accepted") {

          setMessage(
            "Senha aceita. Aguardando vídeo..."
          );

          setStatus("Autenticado");

        } else if (data.type === "denied") {

          setMessage(
            "Senha incorreta ou acesso recusado.",
            true
          );

          disconnect();

        } else if (data.type === "full") {

          setMessage(
            "Limite de cinco espectadores atingido.",
            true
          );

          disconnect();

        }

      });

      conn.on("error", () => {

        setMessage(
          "Erro no canal de sinalização.",
          true
        );

        disconnect();

      });

    });

    peer.on("call", incoming => {

      call = incoming;

      call.on("stream", remoteStream => {

        $("screen").srcObject = remoteStream;

        $("disconnect").disabled = false;

        $("clock").classList.remove("hidden");

        if (clockTimer) {
          clearInterval(clockTimer);
        }

        clockTimer = startLiveClock("clock");

        setStatus("Ao vivo");

        setMessage(
          "Conectado. Recebendo transmissão em tempo real."
        );

        $("screen").play().catch(() => {});

      });

      call.on("close", () => {

        setStatus("Desconectado");

        setMessage(
          "O transmissor encerrou a conexão."
        );

      });

      call.answer();

    });

    peer.on("error", err => {

      setMessage(
        "Não foi possível conectar: " + err.type,
        true
      );

      $("connect").disabled = false;

      setStatus("Erro");

    });

  });

  $("disconnect").addEventListener(
    "click",
    disconnect
  );

  window.addEventListener("beforeunload", () => {

    try {
      peer?.destroy();
    } catch (_) {}

  });

})();
