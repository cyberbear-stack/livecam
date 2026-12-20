
(() => {
  const $ = id => document.getElementById(id);

  let peer = null;
  let stream = null;
  let room = null;

  const viewers = new Map();
  const MAX_VIEWERS = 5;

  const count = () => {
    $("count").textContent =
      `${viewers.size} / ${MAX_VIEWERS}`;
  };

  async function loadCameras() {
    try {
      const devices =
        await navigator.mediaDevices.enumerateDevices();

      devices
        .filter(d => d.kind === "videoinput")
        .forEach((d, i) => {
          const option = document.createElement("option");

          option.value = d.deviceId;
          option.textContent =
            d.label || `Câmera ${i + 1}`;

          $("camera").append(option);
        });
    } catch (_) {}
  }

  function cleanup() {
    viewers.forEach(v => {
      try {
        v.conn.close();
        v.call?.close();
      } catch (_) {}
    });

    viewers.clear();
    count();

    if (peer) {
      peer.destroy();
      peer = null;
    }

    if (stream) {
      stream.getTracks().forEach(t => t.stop());
      stream = null;
    }

    $("preview").srcObject = null;
    $("start").disabled = false;
    $("stop").disabled = true;
    $("shareBox").classList.add("hidden");

    setStatus("Encerrado");
  }

  $("start").addEventListener("click", async () => {
    const password = $("password").value;

    if (password.length < 8) {
      setMessage(
        "Use uma senha com pelo menos 8 caracteres.",
        true
      );
      return;
    }

    $("start").disabled = true;

    setMessage("Solicitando acesso à câmera e microfone...");

    try {
      const deviceId = $("camera").value;

      stream = await navigator.mediaDevices.getUserMedia({
        video: deviceId
          ? { deviceId: { exact: deviceId } }
          : true,
        audio: true
      });

      $("preview").srcObject = stream;

      room = randomRoomId();

      peer = new Peer(
        "livecam-" + room,
        { debug: 1 }
      );

      peer.on("open", () => {
        const url = new URL(
          "viewer.html",
          location.href
        );

        url.searchParams.set("room", room);

        $("shareUrl").value = url.toString();
        $("shareBox").classList.remove("hidden");

        $("stop").disabled = false;

        setStatus("Transmitindo");

        setMessage(
          "Transmissão ativa. Compartilhe o link e a senha."
        );
      });

      peer.on("connection", conn => {

        if (viewers.size >= MAX_VIEWERS) {
          conn.on("open", () => {
            conn.send({ type: "full" });
          });

          setTimeout(() => conn.close(), 1000);
          return;
        }

        const record = {
          conn,
          call: null,
          authenticated: false
        };

        viewers.set(conn.peer, record);
        count();

        conn.on("open", () => {
          conn.send({
            type: "challenge",
            nonce: randomNonce()
          });
        });

        conn.on("data", async data => {

          if (
            !data ||
            data.type !== "proof" ||
            record.authenticated
          ) return;

          try {
            const key = await deriveLiveCamKey(
              password,
              room
            );

            const valid = await crypto.subtle.verify(
              "HMAC",
              key,
              Uint8Array.from(
                atob(data.proof),
                c => c.charCodeAt(0)
              ),
              Uint8Array.from(
                atob(data.nonce),
                c => c.charCodeAt(0)
              )
            );

            if (!valid) {
              conn.send({ type: "denied" });
              conn.close();
              return;
            }

            record.authenticated = true;

            conn.send({ type: "accepted" });

            record.call = peer.call(
              conn.peer,
              stream
            );

          } catch (_) {
            conn.close();
          }
        });

        conn.on("close", () => {
          viewers.delete(conn.peer);
          count();
        });

        conn.on("error", () => {
          viewers.delete(conn.peer);
          count();
        });
      });

      peer.on("error", err => {
        setMessage(
          "Erro de conexão: " + err.type,
          true
        );
      });

    } catch (err) {
      if (stream) {
        stream.getTracks().forEach(t => t.stop());
        stream = null;
      }

      $("preview").srcObject = null;
      $("start").disabled = false;

      setStatus("Erro");

      setMessage(
        "Não foi possível iniciar: " + err.message,
        true
      );
    }
  });

  $("stop").addEventListener("click", cleanup);

  $("copy").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(
        $("shareUrl").value
      );

      $("copy").textContent = "Copiado";

    } catch (_) {
      $("shareUrl").select();
      document.execCommand("copy");
    }
  });

  window.addEventListener("beforeunload", () => {
    if (peer) peer.destroy();

    if (stream) {
      stream.getTracks().forEach(t => t.stop());
    }
  });

  loadCameras();
})();
