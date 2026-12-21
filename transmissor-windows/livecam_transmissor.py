"""
LiveCam Transmissor
===================

Programa que transmite a webcam e o microfone deste computador para até
5 espectadores, que assistem pelo navegador (página viewer.html do site).

- Roda fora do navegador: continua transmitindo com o Windows bloqueado.
- Impede o computador de suspender e bloqueia reinicializações enquanto roda.
- Reabre a câmera e o microfone sozinho se eles falharem.
- Reconecta sozinho se a internet cair.
- Nada é gravado: o vídeo vai direto (WebRTC, criptografado) para quem assiste.

Uso:
    python livecam_transmissor.py              inicia a transmissão
    python livecam_transmissor.py --configurar muda senha, câmera, microfone...
"""

import argparse
import asyncio
import base64
import fractions
import getpass
import hashlib
import hmac
import json
import os
import secrets
import sys
import threading
import time
import warnings
from pathlib import Path

os.environ.setdefault("OPENCV_LOG_LEVEL", "ERROR")   # janela sem avisos técnicos

import av
import numpy as np
from aiortc import (
    MediaStreamTrack,
    RTCConfiguration,
    RTCIceServer,
    RTCPeerConnection,
    RTCSessionDescription,
)
from aiortc.mediastreams import MediaStreamError
import websockets

# ----------------------------------------------------------------------------
# Configurações fixas
# ----------------------------------------------------------------------------

MAX_VIEWERS = 5
DEFAULT_SIGNAL = "wss://0.peerjs.com:443/"   # servidor gratuito de "apresentação"
PEER_KEY = "peerjs"
ICE_SERVERS = ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"]
PBKDF2_ITERATIONS = 180000                    # igual ao js/crypto.js do site

HERE = Path(__file__).resolve().parent
CONFIG_FILE = HERE / "config.json"

QUALITIES = {
    "1": ("480p (leve, recomendado para PCs mais simples)", 640, 480, 20),
    "2": ("720p (melhor imagem)", 1280, 720, 25),
}


def log(msg):
    print(time.strftime("%d/%m %H:%M:%S"), " ", msg, flush=True)


def b64(data):
    return base64.b64encode(data).decode()


def derive_key(password, room):
    """Mesma derivação do site (PBKDF2-SHA256). A senha em si não é guardada."""
    return hashlib.pbkdf2_hmac(
        "sha256", password.encode(), ("livecam:" + room).encode(), PBKDF2_ITERATIONS, 32
    )


# ----------------------------------------------------------------------------
# Proteções do Windows
# ----------------------------------------------------------------------------

def already_running():
    """Evita dois transmissores ao mesmo tempo (eles brigariam pelo mesmo link)."""
    if sys.platform != "win32":
        return False
    import ctypes
    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    global _MUTEX
    k32.CreateMutexW.restype = ctypes.c_void_p
    _MUTEX = k32.CreateMutexW(None, False, "Local\\LiveCamTransmissor")
    return ctypes.get_last_error() == 183   # ERROR_ALREADY_EXISTS


def windows_protections():
    """Mantém o PC acordado e o programa em ritmo normal com a tela bloqueada."""
    if sys.platform != "win32":
        return
    import ctypes
    from ctypes import wintypes

    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    k32.GetCurrentProcess.restype = wintypes.HANDLE

    # 1) Não deixar o console "congelar" o programa se alguém clicar nele
    #    (modo de seleção rápida do Prompt de Comando pausa a execução).
    try:
        k32.GetStdHandle.restype = wintypes.HANDLE
        handle = k32.GetStdHandle(-10)
        mode = wintypes.DWORD()
        if k32.GetConsoleMode(handle, ctypes.byref(mode)):
            k32.SetConsoleMode(handle, (mode.value & ~0x0040) | 0x0080)
    except Exception:
        pass

    # 2) Prioridade acima do normal.
    try:
        k32.SetPriorityClass.argtypes = [wintypes.HANDLE, wintypes.DWORD]
        k32.SetPriorityClass(k32.GetCurrentProcess(), 0x00008000)
    except Exception:
        pass

    # 3) Desliga o "modo de eficiência" (EcoQoS) do Windows para este processo,
    #    que pode deixá-lo lento quando ninguém está usando o computador.
    try:
        class PowerThrottling(ctypes.Structure):
            _fields_ = [("Version", wintypes.ULONG),
                        ("ControlMask", wintypes.ULONG),
                        ("StateMask", wintypes.ULONG)]
        state = PowerThrottling(1, 0x1, 0x0)
        k32.SetProcessInformation.argtypes = [wintypes.HANDLE, ctypes.c_int,
                                              ctypes.c_void_p, wintypes.DWORD]
        k32.SetProcessInformation(k32.GetCurrentProcess(), 4,
                                  ctypes.byref(state), ctypes.sizeof(state))
    except Exception:
        pass

    # 4) Relógio do sistema mais preciso (áudio e vídeo mais estáveis).
    try:
        ctypes.WinDLL("winmm").timeBeginPeriod(1)
    except Exception:
        pass

    keep_awake()

    # 5) Bloqueia pedidos de desligar/reiniciar enquanto o programa roda.
    threading.Thread(target=_shutdown_blocker, daemon=True).start()


def keep_awake():
    """Impede suspensão/hibernação enquanto o programa roda (tela pode apagar)."""
    if sys.platform != "win32":
        return
    import ctypes
    ES_CONTINUOUS, ES_SYSTEM_REQUIRED, ES_AWAYMODE_REQUIRED = 0x80000000, 0x1, 0x40
    ctypes.windll.kernel32.SetThreadExecutionState(
        ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_AWAYMODE_REQUIRED
    )


def _shutdown_blocker():
    """Janela invisível que recusa pedidos de desligar/reiniciar o Windows."""
    try:
        import ctypes
        from ctypes import wintypes

        user32 = ctypes.WinDLL("user32", use_last_error=True)
        k32 = ctypes.WinDLL("kernel32", use_last_error=True)

        LRESULT = ctypes.c_ssize_t
        WNDPROC = ctypes.WINFUNCTYPE(LRESULT, wintypes.HWND, wintypes.UINT,
                                     wintypes.WPARAM, wintypes.LPARAM)
        WM_QUERYENDSESSION = 0x0011

        user32.DefWindowProcW.argtypes = [wintypes.HWND, wintypes.UINT,
                                          wintypes.WPARAM, wintypes.LPARAM]
        user32.DefWindowProcW.restype = LRESULT

        def proc(hwnd, msg, wparam, lparam):
            if msg == WM_QUERYENDSESSION:
                log("O Windows tentou desligar ou reiniciar: pedido RECUSADO pelo LiveCam.")
                return 0
            return user32.DefWindowProcW(hwnd, msg, wparam, lparam)

        wndproc = WNDPROC(proc)

        class WNDCLASSW(ctypes.Structure):
            _fields_ = [("style", wintypes.UINT), ("lpfnWndProc", WNDPROC),
                        ("cbClsExtra", ctypes.c_int), ("cbWndExtra", ctypes.c_int),
                        ("hInstance", wintypes.HINSTANCE), ("hIcon", wintypes.HICON),
                        ("hCursor", wintypes.HANDLE), ("hbrBackground", wintypes.HBRUSH),
                        ("lpszMenuName", wintypes.LPCWSTR), ("lpszClassName", wintypes.LPCWSTR)]

        k32.GetModuleHandleW.restype = wintypes.HMODULE
        hinst = k32.GetModuleHandleW(None)

        wc = WNDCLASSW()
        wc.lpfnWndProc = wndproc
        wc.hInstance = hinst
        wc.lpszClassName = "LiveCamShutdownBlocker"
        user32.RegisterClassW(ctypes.byref(wc))

        user32.CreateWindowExW.restype = wintypes.HWND
        user32.CreateWindowExW.argtypes = [
            wintypes.DWORD, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD,
            ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
            wintypes.HWND, wintypes.HMENU, wintypes.HINSTANCE, wintypes.LPVOID]
        hwnd = user32.CreateWindowExW(0, wc.lpszClassName, "LiveCam", 0,
                                      0, 0, 0, 0, None, None, hinst, None)
        if not hwnd:
            return

        user32.ShutdownBlockReasonCreate.argtypes = [wintypes.HWND, wintypes.LPCWSTR]
        user32.ShutdownBlockReasonCreate(hwnd, "O LiveCam está transmitindo a câmera.")
        # Ser um dos primeiros programas consultados ao desligar.
        k32.SetProcessShutdownParameters(0x3FF, 0)

        msg = wintypes.MSG()
        while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
            user32.TranslateMessage(ctypes.byref(msg))
            user32.DispatchMessageW(ctypes.byref(msg))
    except Exception as e:
        log(f"Aviso: bloqueio de reinicialização indisponível ({e}).")


# ----------------------------------------------------------------------------
# Câmera
# ----------------------------------------------------------------------------

class Camera:
    """Lê a câmera continuamente numa thread e guarda o quadro mais recente.
    Se a câmera falhar ou travar, ela é reaberta automaticamente."""

    def __init__(self, source, width, height, fps, test=False):
        self.source = source
        self.width, self.height, self.fps = width, height, fps
        self.test = test
        self.frame = np.zeros((height, width, 3), np.uint8)
        self.frame_time = 0.0
        self.lock = threading.Lock()
        self.restart = threading.Event()
        self.cap = None

    def start(self):
        threading.Thread(target=self._run_test if self.test else self._run, daemon=True).start()

    def latest(self):
        with self.lock:
            return self.frame

    def _set(self, frame):
        with self.lock:
            self.frame = frame
            self.frame_time = time.time()

    def _open(self):
        import cv2
        if isinstance(self.source, int) and sys.platform == "win32":
            cap = cv2.VideoCapture(self.source, cv2.CAP_DSHOW)
        else:
            cap = cv2.VideoCapture(self.source)
        cap.set(cv2.CAP_PROP_FRAME_WIDTH, self.width)
        cap.set(cv2.CAP_PROP_FRAME_HEIGHT, self.height)
        cap.set(cv2.CAP_PROP_FPS, self.fps)
        return cap

    def _run(self):
        announced_fail = False
        while True:
            self.restart.clear()
            cap = self._open()
            self.cap = cap
            if not cap.isOpened():
                if not announced_fail:
                    log("Câmera indisponível. Tentando abrir de novo a cada 3 s…")
                    announced_fail = True
                cap.release()
                time.sleep(3)
                continue

            fails = 0
            first = True
            while not self.restart.is_set():
                ok, frame = cap.read()
                if ok and frame is not None:
                    if first:
                        h, w = frame.shape[:2]
                        log(f"Câmera ligada ({w}x{h}).")
                        first = False
                        announced_fail = False
                    if frame.shape[1] % 2 or frame.shape[0] % 2:
                        frame = frame[: frame.shape[0] // 2 * 2, : frame.shape[1] // 2 * 2]
                    self._set(frame)
                    fails = 0
                else:
                    fails += 1
                    time.sleep(0.05)
                    if fails > 40:   # ~2 s sem imagem
                        log("A câmera parou de enviar imagem. Reabrindo…")
                        break
            try:
                cap.release()
            except Exception:
                pass
            self.cap = None
            time.sleep(1)

    def _run_test(self):
        """Imagem de teste (usada só com --teste)."""
        import cv2
        n = 0
        while True:
            img = np.zeros((self.height, self.width, 3), np.uint8)
            img[:] = (60, 40, 20)
            x = int((n * 8) % self.width)
            cv2.rectangle(img, (x, 0), (x + 40, self.height), (0, 200, 255), -1)
            cv2.putText(img, time.strftime("%H:%M:%S") + f" #{n}", (20, 60),
                        cv2.FONT_HERSHEY_SIMPLEX, 1.5, (255, 255, 255), 3)
            self._set(img)
            n += 1
            time.sleep(1 / self.fps)

    def check(self):
        """Chamado periodicamente: se nenhum quadro chegou há 8 s, força reabrir."""
        if self.test or not self.frame_time:
            return
        if time.time() - self.frame_time > 8 and not self.restart.is_set():
            log("Câmera travada há mais de 8 s. Forçando reabertura…")
            self.restart.set()
            try:
                if self.cap is not None:
                    self.cap.release()
            except Exception:
                pass
            self.frame_time = time.time()


class CameraTrack(MediaStreamTrack):
    kind = "video"

    def __init__(self, camera):
        super().__init__()
        self.camera = camera
        self.interval = 1.0 / camera.fps
        self.t0 = time.monotonic()
        self.next = self.t0

    async def recv(self):
        if self.readyState != "live":
            raise MediaStreamError
        now = time.monotonic()
        if self.next > now:
            await asyncio.sleep(self.next - now)
        elif now - self.next > 1:
            self.next = now
        self.next += self.interval

        frame = av.VideoFrame.from_ndarray(self.camera.latest(), format="bgr24")
        frame.pts = int((time.monotonic() - self.t0) * 90000)
        frame.time_base = fractions.Fraction(1, 90000)
        return frame


# ----------------------------------------------------------------------------
# Microfone
# ----------------------------------------------------------------------------

class Microphone:
    """Captura o microfone numa thread e distribui blocos de 20 ms para os
    espectadores. Se o microfone parar, é reaberto automaticamente."""

    def __init__(self, device, loop, test=False):
        self.device = device
        self.loop = loop
        self.test = test
        self.rate = 48000
        self.queues = set()
        self.last = 0.0

    def start(self):
        threading.Thread(target=self._run_test if self.test else self._run, daemon=True).start()

    def _push(self, data):
        for q in list(self.queues):
            if q.full():
                try:
                    q.get_nowait()
                except asyncio.QueueEmpty:
                    pass
            q.put_nowait(data)

    def _deliver(self, data):
        self.last = time.time()
        try:
            self.loop.call_soon_threadsafe(self._push, data)
        except RuntimeError:
            pass

    def _run(self):
        import sounddevice as sd
        announced_fail = False
        while True:
            stream = None
            for rate in (48000, 44100, None):
                try:
                    if rate is None:
                        info = sd.query_devices(self.device, "input")
                        rate = int(info["default_samplerate"])
                    block = rate // 50
                    stream = sd.InputStream(
                        samplerate=rate, channels=1, dtype="int16", blocksize=block,
                        device=self.device,
                        callback=lambda indata, frames, t, status: self._deliver(indata[:, 0].copy()),
                    )
                    stream.start()
                    self.rate = rate
                    break
                except Exception as e:
                    err = e
                    stream = None
            if stream is None:
                if not announced_fail:
                    log(f"Microfone indisponível ({err}). Tentando de novo a cada 5 s…")
                    announced_fail = True
                time.sleep(5)
                continue

            log("Microfone ligado.")
            announced_fail = False
            self.last = time.time()
            while stream.active and time.time() - self.last < 3:
                time.sleep(0.5)
            log("O microfone parou. Reabrindo…")
            try:
                stream.close()
            except Exception:
                pass
            time.sleep(1)

    def _run_test(self):
        """Tom de teste (usado só com --teste)."""
        n = 0
        block = self.rate // 50
        start = time.monotonic()
        while True:
            t = (np.arange(block) + n * block) / self.rate
            self._deliver((np.sin(2 * np.pi * 440 * t) * 3000).astype(np.int16))
            n += 1
            delay = start + n * 0.02 - time.monotonic()
            if delay > 0:
                time.sleep(delay)


class MicTrack(MediaStreamTrack):
    kind = "audio"

    def __init__(self, mic):
        super().__init__()
        self.mic = mic
        self.queue = asyncio.Queue(maxsize=10)
        mic.queues.add(self.queue)
        self.samples = 0
        self.start_time = None

    async def recv(self):
        if self.readyState != "live":
            raise MediaStreamError
        rate = self.mic.rate
        block = rate // 50
        if self.start_time is None:
            self.start_time = time.monotonic()
        target = self.start_time + self.samples / rate
        delay = target - time.monotonic()
        if delay > 0:
            await asyncio.sleep(delay)
        elif delay < -0.5:
            self.start_time = time.monotonic() - self.samples / rate

        # Mantém a latência baixa: descarta atraso acumulado.
        while self.queue.qsize() > 3:
            self.queue.get_nowait()
        try:
            data = self.queue.get_nowait()
        except asyncio.QueueEmpty:
            data = np.zeros(block, np.int16)   # silêncio se o microfone falhar
        if len(data) != block:
            data = np.resize(data, block)

        frame = av.AudioFrame.from_ndarray(data.reshape(1, -1), format="s16", layout="mono")
        frame.sample_rate = rate
        frame.pts = self.samples
        frame.time_base = fractions.Fraction(1, rate)
        self.samples += block
        return frame

    def stop(self):
        self.mic.queues.discard(self.queue)
        super().stop()


# ----------------------------------------------------------------------------
# Servidor de sinalização (apenas "apresenta" transmissor e espectadores)
# ----------------------------------------------------------------------------

class Signaling:
    def __init__(self, base_url, peer_id, token, on_message):
        if not base_url.endswith("/"):
            base_url += "/"
        self.url = (f"{base_url}peerjs?key={PEER_KEY}&id={peer_id}"
                    f"&token={token}&version=1.5.5")
        self.on_message = on_message
        self.ws = None
        self.online = False

    async def send(self, msg):
        ws = self.ws
        if ws is None:
            return
        try:
            await ws.send(json.dumps(msg))
        except Exception:
            pass

    async def _heartbeat(self, ws):
        while True:
            await asyncio.sleep(5)
            await ws.send(json.dumps({"type": "HEARTBEAT"}))

    async def run(self):
        first = True
        while True:
            hb = None
            wait = 5
            try:
                async with websockets.connect(self.url, open_timeout=20, ping_interval=20,
                                              ping_timeout=20, max_size=2 ** 22) as ws:
                    self.ws = ws
                    hb = asyncio.create_task(self._heartbeat(ws))
                    async for raw in ws:
                        try:
                            msg = json.loads(raw)
                        except ValueError:
                            continue
                        kind = msg.get("type")
                        if kind == "OPEN":
                            self.online = True
                            log("NO AR: conectado ao servidor. Espectadores já podem entrar.")
                            first = False
                        elif kind == "ID-TAKEN":
                            log("O endereço ainda está preso a uma sessão anterior. "
                                "Aguardando liberar (até 1 minuto)…")
                            wait = 15
                            break
                        elif kind == "ERROR":
                            log(f"Servidor informou erro: {msg.get('payload')}")
                        else:
                            self.on_message(msg)
            except Exception as e:
                if first:
                    log(f"Sem conexão com o servidor ({type(e).__name__}). Tentando de novo…")
            finally:
                if hb:
                    hb.cancel()
                if self.online:
                    log("Conexão com o servidor caiu. Quem já assiste continua vendo. Reconectando…")
                self.ws = None
                self.online = False
            await asyncio.sleep(wait)


# ----------------------------------------------------------------------------
# Transmissor
# ----------------------------------------------------------------------------

class Viewer:
    def __init__(self, vid):
        self.id = vid
        self.nonce = None
        self.pc = None
        self.authenticated = False
        self.since = time.time()
        self.last_seen = time.time()


class Host:
    def __init__(self, cfg, camera, mic, signal_url):
        self.key = bytes.fromhex(cfg["key"])
        self.camera = camera
        self.mic = mic
        self.viewers = {}
        self.tasks = set()
        self.signaling = Signaling(signal_url, "livecam-" + cfg["room"], cfg["token"],
                                   self._on_message)

    def watching(self):
        return sum(1 for v in self.viewers.values() if v.authenticated)

    def _on_message(self, msg):
        task = asyncio.ensure_future(self._handle(msg))
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    async def _reply(self, dst, payload):
        await self.signaling.send({"type": "ANSWER", "dst": dst, "payload": payload})

    async def _handle(self, msg):
        kind = msg.get("type")
        src = msg.get("src")
        if not src:
            return
        if kind in ("LEAVE", "EXPIRE"):
            await self.drop(src, quiet=True)
            return
        if kind != "OFFER":
            return
        payload = msg.get("payload") or {}
        step = payload.get("t")

        try:
            if step == "hello":
                await self.drop(src, quiet=True)
                v = Viewer(src)
                v.nonce = secrets.token_bytes(32)
                self.viewers[src] = v
                await self._reply(src, {"t": "challenge", "nonce": b64(v.nonce)})

            elif step == "proof":
                v = self.viewers.get(src)
                if not v or not v.nonce or v.authenticated:
                    return
                nonce, v.nonce = v.nonce, None
                expected = hmac.new(self.key, nonce, hashlib.sha256).digest()
                try:
                    given = base64.b64decode(payload.get("proof", ""))
                except Exception:
                    given = b""
                if not hmac.compare_digest(expected, given):
                    log("Tentativa com senha incorreta recusada.")
                    await self._reply(src, {"t": "denied"})
                    await self.drop(src, quiet=True)
                    return
                if self.watching() >= MAX_VIEWERS:
                    log("Espectador recusado: limite de 5 atingido.")
                    await self._reply(src, {"t": "full"})
                    await self.drop(src, quiet=True)
                    return
                v.authenticated = True
                await self._start_media(v)

            elif step == "answer":
                v = self.viewers.get(src)
                if v and v.pc and v.pc.signalingState == "have-local-offer":
                    await v.pc.setRemoteDescription(
                        RTCSessionDescription(sdp=payload.get("sdp", ""), type="answer"))

            elif step == "bye":
                await self.drop(src)
        except Exception as e:
            log(f"Erro ao atender espectador: {e}")
            await self.drop(src, quiet=True)

    async def _start_media(self, v):
        pc = RTCPeerConnection(RTCConfiguration(
            iceServers=[RTCIceServer(urls=url) for url in ICE_SERVERS]))
        v.pc = pc

        channel = pc.createDataChannel("ctl")

        @channel.on("message")
        def _on_ping(_message):
            v.last_seen = time.time()

        @pc.on("connectionstatechange")
        async def _on_state():
            if self.viewers.get(v.id) is not v:
                return
            if pc.connectionState == "connected":
                log(f"Espectador assistindo ({self.watching()} de {MAX_VIEWERS}).")
            elif pc.connectionState in ("failed", "closed"):
                await self.drop(v.id)

        pc.addTrack(CameraTrack(self.camera))
        if self.mic:
            pc.addTrack(MicTrack(self.mic))

        await pc.setLocalDescription(await pc.createOffer())
        v.last_seen = time.time()
        await self._reply(v.id, {"t": "offer", "sdp": pc.localDescription.sdp})

    async def drop(self, vid, quiet=False):
        v = self.viewers.pop(vid, None)
        if not v:
            return
        if v.pc:
            try:
                await v.pc.close()
            except Exception:
                pass
        if v.authenticated and not quiet:
            log(f"Espectador saiu ({self.watching()} de {MAX_VIEWERS}).")

    async def watchdog(self):
        last_status = 0
        while True:
            await asyncio.sleep(5)
            keep_awake()
            self.camera.check()
            now = time.time()
            for vid, v in list(self.viewers.items()):
                if not v.authenticated and now - v.since > 30:
                    await self.drop(vid, quiet=True)
                elif v.authenticated and now - v.last_seen > 30:
                    await self.drop(vid)
            if now - last_status > 600:
                last_status = now
                state = "no ar" if self.signaling.online else "reconectando"
                log(f"Situação: {state}, {self.watching()} espectador(es).")

    async def shutdown(self):
        for vid in list(self.viewers):
            await self._reply(vid, {"t": "bye"})
            await self.drop(vid, quiet=True)


# ----------------------------------------------------------------------------
# Configuração
# ----------------------------------------------------------------------------

def ask(prompt, default=None):
    suffix = f" [{default}]" if default not in (None, "") else ""
    value = input(f"{prompt}{suffix}: ").strip()
    return value or (default if default is not None else "")


def list_cameras():
    import cv2
    found = []
    for i in range(6):
        cap = cv2.VideoCapture(i, cv2.CAP_DSHOW) if sys.platform == "win32" else cv2.VideoCapture(i)
        if cap.isOpened():
            ok, frame = cap.read()
            if ok and frame is not None:
                found.append((i, f"{frame.shape[1]}x{frame.shape[0]}"))
        cap.release()
    return found


def list_microphones():
    import sounddevice as sd
    try:
        default_in = sd.default.device[0]
        default_api = sd.query_devices(default_in)["hostapi"] if default_in is not None and default_in >= 0 else 0
    except Exception:
        default_in, default_api = None, 0
    mics = []
    for i, d in enumerate(sd.query_devices()):
        if d["max_input_channels"] > 0 and d["hostapi"] == default_api:
            mics.append((i, d["name"], i == default_in))
    return mics


def configure(old=None):
    old = old or {}
    print()
    print("=" * 60)
    print(" CONFIGURAÇÃO DO LIVECAM TRANSMISSOR")
    print("=" * 60)

    print("\n1) Endereço do seu site no GitHub Pages")
    print("   Exemplo: https://seu-usuario.github.io/livecam/")
    while True:
        site = ask("   Endereço", old.get("site"))
        if site.startswith("http"):
            break
        print("   O endereço deve começar com https://")
    if not site.endswith("/"):
        site += "/"

    print("\n2) Senha para assistir (mínimo 8 caracteres; o que você digitar não aparece)")
    while True:
        pw = getpass.getpass("   Senha: ")
        if len(pw) < 8:
            print("   Muito curta. Use pelo menos 8 caracteres.")
            continue
        if getpass.getpass("   Repita a senha: ") != pw:
            print("   As senhas não conferem. Tente de novo.")
            continue
        break

    print("\n3) Câmera (procurando…)")
    cams = list_cameras()
    if not cams:
        print("   Nenhuma câmera encontrada agora. Será usada a câmera 0;")
        print("   o programa fica tentando abri-la até ela aparecer.")
        camera = 0
    else:
        for i, res in cams:
            print(f"   {i}: câmera {i} ({res})")
        camera = int(ask("   Número da câmera", str(old.get("camera", cams[0][0]))))

    print("\n4) Microfone")
    mic = None
    try:
        mics = list_microphones()
    except Exception:
        mics = []
    print("   0: sem áudio")
    default_choice = "0"
    for n, (idx, name, is_default) in enumerate(mics, start=1):
        print(f"   {n}: {name}{'  (padrão do Windows)' if is_default else ''}")
        if is_default:
            default_choice = str(n)
    choice = ask("   Escolha", default_choice)
    if choice.isdigit() and 1 <= int(choice) <= len(mics):
        mic = mics[int(choice) - 1][0]

    print("\n5) Qualidade")
    for k, (label, *_r) in QUALITIES.items():
        print(f"   {k}: {label}")
    q = ask("   Escolha", "1")
    _label, width, height, fps = QUALITIES.get(q, QUALITIES["1"])

    room = old.get("room") or secrets.token_hex(16)
    cfg = {
        "site": site,
        "room": room,
        "key": derive_key(pw, room).hex(),   # a senha em si não é salva
        "token": old.get("token") or secrets.token_hex(8),
        "camera": camera,
        "microphone": mic,
        "width": width,
        "height": height,
        "fps": fps,
    }
    CONFIG_FILE.write_text(json.dumps(cfg, indent=2), encoding="utf-8")
    print("\nConfiguração salva.")
    return cfg


def load_config():
    try:
        return json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
    except Exception:
        return None


# ----------------------------------------------------------------------------
# Principal
# ----------------------------------------------------------------------------

async def run(cfg, args):
    loop = asyncio.get_running_loop()
    camera = Camera(cfg["camera"], cfg["width"], cfg["height"], cfg["fps"], test=args.teste)
    camera.start()
    mic = None
    if cfg.get("microphone") is not None or args.teste:
        mic = Microphone(cfg.get("microphone"), loop, test=args.teste)
        mic.start()

    host = Host(cfg, camera, mic, args.sinalizacao)
    try:
        await asyncio.gather(host.signaling.run(), host.watchdog())
    finally:
        await host.shutdown()


def main():
    parser = argparse.ArgumentParser(description="LiveCam Transmissor")
    parser.add_argument("--configurar", action="store_true", help="muda senha, câmera etc.")
    parser.add_argument("--teste", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--sinalizacao", default=DEFAULT_SIGNAL, help=argparse.SUPPRESS)
    parser.add_argument("--config", default=None, help=argparse.SUPPRESS)
    args = parser.parse_args()

    global CONFIG_FILE
    if args.config:
        CONFIG_FILE = Path(args.config)

    warnings.filterwarnings("ignore")   # mantém a janela limpa
    if sys.platform == "win32":
        if hasattr(asyncio, "WindowsSelectorEventLoopPolicy"):
            asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())
        os.system("title LiveCam Transmissor")

    cfg = load_config()
    if args.configurar or not cfg:
        cfg = configure(cfg)
        if args.configurar:
            print("Se o LiveCam já estiver transmitindo, feche a janela dele e abra")
            print("de novo pelo atalho 'LiveCam Transmissor' para usar a nova configuração.")
            return

    if already_running():
        print("O LiveCam Transmissor já está aberto em outra janela.")
        time.sleep(5)
        sys.exit(3)

    print()
    print("=" * 60)
    print(" LIVECAM TRANSMISSOR")
    print("=" * 60)
    print(" Link para os espectadores:")
    print(f"   {cfg['site']}viewer.html?room={cfg['room']}")
    print()
    print(" Pode bloquear o computador (Windows + L): a transmissão continua.")
    print(" NÃO feche esta janela (pode minimizar).")
    print("=" * 60)
    print()

    windows_protections()

    while True:
        try:
            asyncio.run(run(cfg, args))
        except KeyboardInterrupt:
            log("Transmissão encerrada.")
            return
        except Exception as e:
            log(f"Erro inesperado ({e}). Reiniciando em 5 s…")
            time.sleep(5)


if __name__ == "__main__":
    main()
