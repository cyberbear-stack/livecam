"""
LiveCam Transmissor
===================

Programa com janela que transmite a webcam e o microfone deste computador
para até 5 espectadores, que assistem pelo navegador (viewer.html do site).

- Roda fora do navegador: continua transmitindo com o Windows bloqueado
  (Windows + L).
- Impede o computador de suspender e recusa pedidos de reiniciar/desligar
  enquanto está aberto.
- Câmera e microfone aparecem com o MESMO NOME que o Windows usa, com
  pré-visualização da imagem e medidor do som para ter certeza da escolha.
- Reabre a câmera e o microfone sozinho se eles falharem e reconecta
  sozinho se a internet cair.
- Nada é gravado: o vídeo vai direto (WebRTC, criptografado) para quem assiste.

Uso:
    pythonw livecam_transmissor.py --vigia   abre a janela e a reabre se fechar por erro
    python  livecam_transmissor.py           abre a janela
"""

import argparse
import asyncio
import base64
import fractions
import hashlib
import hmac
import json
import os
import queue
import re
import secrets
import subprocess
import sys
import threading
import time
import traceback
import warnings
from pathlib import Path

os.environ.setdefault("OPENCV_LOG_LEVEL", "ERROR")

# ----------------------------------------------------------------------------
# Configurações fixas
# ----------------------------------------------------------------------------

APP_NAME = "LiveCam Transmissor"
DEFAULT_SITE = "https://cyberbear-stack.github.io/livecam/"
# Servidores gratuitos de "apresentação" (iguais aos do js/crypto.js do site).
# São usados todos ao mesmo tempo: basta um funcionar.
DEFAULT_SERVERS = [
    "mqtt:wss://broker.emqx.io:8084/mqtt",
    "mqtt:wss://broker.hivemq.com:8884/mqtt",
    "mqtt:wss://test.mosquitto.org:8081/mqtt",
    "peerjs:wss://0.peerjs.com:443/",
]
MAX_VIEWERS = 5
STUN_SERVERS = ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"]
PBKDF2_ITERATIONS = 180000                    # igual ao js/crypto.js do site
EXIT_ALREADY_RUNNING = 3

AUDIO_RATE = 48000
AUDIO_BLOCK = AUDIO_RATE // 50                # 20 ms

PREVIEW_W, PREVIEW_H = 448, 252

QUALITIES = {
    "480p": ("480p - leve (recomendado)", 640, 480, 20),
    "720p": ("720p - melhor imagem", 1280, 720, 25),
}

MIC_NONE = "Sem áudio"
MIC_DEFAULT = "Microfone padrão do Windows"
CAMERA_TEST = "Imagem de teste"

HERE = Path(__file__).resolve().parent
CONFIG_FILE = HERE / "config.json"
LOG_FILE = HERE / "livecam.log"

IS_WINDOWS = sys.platform == "win32"


# ----------------------------------------------------------------------------
# Registro de eventos (janela + arquivo livecam.log)
# ----------------------------------------------------------------------------

_log_lock = threading.Lock()
_log_queue = queue.Queue()


def log(msg):
    line = time.strftime("%d/%m %H:%M:%S") + "  " + msg
    with _log_lock:
        try:
            if LOG_FILE.exists() and LOG_FILE.stat().st_size > 2_000_000:
                LOG_FILE.replace(LOG_FILE.with_name("livecam.antigo.log"))
            with open(LOG_FILE, "a", encoding="utf-8") as f:
                f.write(line + "\n")
        except Exception:
            pass
    if sys.stdout is not None:
        try:
            print(line, flush=True)
        except Exception:
            pass
    _log_queue.put(line)


def b64(data):
    return base64.b64encode(data).decode()


def derive_key(password, room):
    """Mesma derivação do site (PBKDF2-SHA256). A senha em si não é guardada."""
    return hashlib.pbkdf2_hmac(
        "sha256", password.encode(), ("livecam:" + room).encode(), PBKDF2_ITERATIONS, 32
    )


# ----------------------------------------------------------------------------
# Configuração (config.json)
# ----------------------------------------------------------------------------

def load_config():
    try:
        cfg = json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
        if not isinstance(cfg, dict):
            cfg = {}
    except Exception:
        cfg = {}
    cfg.setdefault("site", DEFAULT_SITE)
    if not cfg["site"].endswith("/"):
        cfg["site"] += "/"
    cfg.setdefault("room", secrets.token_hex(16))
    cfg.setdefault("token", secrets.token_hex(8))
    if cfg.get("quality") not in QUALITIES:
        cfg["quality"] = "720p" if cfg.get("width", 0) >= 1280 else "480p"
    cfg.setdefault("camera_name", None)
    cfg.setdefault("mic_name", MIC_DEFAULT)
    cfg.setdefault("transmitting", True)
    return cfg


def save_config(cfg):
    try:
        tmp = CONFIG_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(cfg, indent=2, ensure_ascii=False), encoding="utf-8")
        tmp.replace(CONFIG_FILE)
    except Exception as e:
        log(f"Não foi possível salvar a configuração ({e}).")


def viewer_link(cfg):
    return f"{cfg['site']}viewer.html?room={cfg['room']}"


# ----------------------------------------------------------------------------
# Proteções do Windows
# ----------------------------------------------------------------------------

_MUTEX = None
_POWER_REQUEST = None


def already_running():
    """Evita dois transmissores ao mesmo tempo (eles brigariam pelo mesmo link)."""
    if not IS_WINDOWS:
        return False
    import ctypes
    global _MUTEX
    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    k32.CreateMutexW.restype = ctypes.c_void_p
    _MUTEX = k32.CreateMutexW(None, False, "Local\\LiveCamTransmissor")
    return ctypes.get_last_error() == 183   # ERROR_ALREADY_EXISTS


def bring_existing_window_to_front():
    if not IS_WINDOWS:
        return
    try:
        import ctypes
        user32 = ctypes.windll.user32
        hwnd = user32.FindWindowW(None, APP_NAME)
        if hwnd:
            user32.ShowWindow(hwnd, 9)          # SW_RESTORE
            user32.SetForegroundWindow(hwnd)
    except Exception:
        pass


def windows_protections():
    """Mantém o PC acordado e o programa em ritmo normal com a tela bloqueada."""
    if not IS_WINDOWS:
        return
    import ctypes
    from ctypes import wintypes

    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    k32.GetCurrentProcess.restype = wintypes.HANDLE

    # Prioridade acima do normal.
    try:
        k32.SetPriorityClass.argtypes = [wintypes.HANDLE, wintypes.DWORD]
        k32.SetPriorityClass(k32.GetCurrentProcess(), 0x00008000)
    except Exception:
        pass

    # Desliga o "modo de eficiência" (EcoQoS), que deixa o programa lento
    # quando ninguém está usando o computador.
    try:
        class PowerThrottling(ctypes.Structure):
            _fields_ = [("Version", wintypes.ULONG),
                        ("ControlMask", wintypes.ULONG),
                        ("StateMask", wintypes.ULONG)]
        state = PowerThrottling(1, 0x1 | 0x4, 0x0)   # EXECUTION_SPEED | IGNORE_TIMER_RESOLUTION
        k32.SetProcessInformation.argtypes = [wintypes.HANDLE, ctypes.c_int,
                                              ctypes.c_void_p, wintypes.DWORD]
        k32.SetProcessInformation(k32.GetCurrentProcess(), 4,
                                  ctypes.byref(state), ctypes.sizeof(state))
    except Exception:
        pass

    # Relógio do sistema mais preciso (áudio e vídeo mais estáveis).
    try:
        ctypes.WinDLL("winmm").timeBeginPeriod(1)
    except Exception:
        pass

    # Pedido de energia permanente: "sistema necessário" e "execução
    # necessária". Impede a suspensão (inclusive o "Modern Standby" dos
    # notebooks) e impede o Windows de congelar o programa com a tela apagada.
    try:
        global _POWER_REQUEST

        class REASON_CONTEXT(ctypes.Structure):
            _fields_ = [("Version", wintypes.ULONG),
                        ("Flags", wintypes.DWORD),
                        ("SimpleReasonString", wintypes.LPWSTR)]

        ctx = REASON_CONTEXT(0, 0x1, "LiveCam transmitindo a câmera")
        k32.PowerCreateRequest.restype = wintypes.HANDLE
        k32.PowerCreateRequest.argtypes = [ctypes.POINTER(REASON_CONTEXT)]
        k32.PowerSetRequest.argtypes = [wintypes.HANDLE, ctypes.c_int]
        handle = k32.PowerCreateRequest(ctypes.byref(ctx))
        if handle and handle != wintypes.HANDLE(-1).value:
            for kind in (1, 2, 3):   # SystemRequired, AwayModeRequired, ExecutionRequired
                k32.PowerSetRequest(handle, kind)
            _POWER_REQUEST = handle
    except Exception:
        pass

    keep_awake()

    # Recusa pedidos de desligar/reiniciar enquanto o programa roda.
    threading.Thread(target=_shutdown_blocker, daemon=True).start()


def keep_awake():
    """Impede suspensão/hibernação enquanto o programa roda (a tela pode apagar)."""
    if not IS_WINDOWS:
        return
    try:
        import ctypes
        ES_CONTINUOUS, ES_SYSTEM_REQUIRED, ES_AWAYMODE_REQUIRED = 0x80000000, 0x1, 0x40
        ctypes.windll.kernel32.SetThreadExecutionState(
            ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_AWAYMODE_REQUIRED
        )
    except Exception:
        pass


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
        hwnd = user32.CreateWindowExW(0, wc.lpszClassName, "LiveCam bloqueio", 0,
                                      0, 0, 0, 0, None, None, hinst, None)
        if not hwnd:
            return

        user32.ShutdownBlockReasonCreate.argtypes = [wintypes.HWND, wintypes.LPCWSTR]
        user32.ShutdownBlockReasonCreate(hwnd, "O LiveCam está transmitindo a câmera.")
        k32.SetProcessShutdownParameters(0x3FF, 0)   # ser consultado primeiro

        msg = wintypes.MSG()
        while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
            user32.TranslateMessage(ctypes.byref(msg))
            user32.DispatchMessageW(ctypes.byref(msg))
    except Exception as e:
        log(f"Aviso: bloqueio de reinicialização indisponível ({e}).")


def open_windows_settings(page):
    """Abre uma página das Configurações do Windows (ex.: 'camera', 'sound')."""
    try:
        if IS_WINDOWS:
            os.startfile(f"ms-settings:{page}")
    except Exception as e:
        log(f"Não foi possível abrir as Configurações do Windows ({e}).")


# ----------------------------------------------------------------------------
# Lista de câmeras (com os nomes que o Windows usa)
# ----------------------------------------------------------------------------

def _com_init():
    if IS_WINDOWS:
        try:
            import comtypes
            comtypes.CoInitialize()
        except Exception:
            pass


def list_cameras():
    """Nomes das câmeras na ordem do DirectShow (a mesma que o OpenCV usa)."""
    if IS_WINDOWS:
        try:
            _com_init()
            from pygrabber.dshow_graph import FilterGraph
            return list(FilterGraph().get_input_devices())
        except Exception as e:
            log(f"Não foi possível ler os nomes das câmeras ({e}). Usando números.")
    names = []
    for i in range(5):
        cap = _open_capture_raw(i)
        if cap.isOpened():
            names.append(f"Câmera {i + 1}")
        cap.release()
    return names


def camera_index(name):
    """Posição atual da câmera com esse nome (muda se algo for plugado)."""
    if name and name.startswith("Câmera ") and name[7:].isdigit() and not IS_WINDOWS:
        return int(name[7:]) - 1
    names = list_cameras()
    if name in names:
        return names.index(name)
    if name and name.startswith("Câmera ") and name[7:].isdigit():
        return int(name[7:]) - 1
    return None


def _open_capture_raw(index):
    import cv2
    if IS_WINDOWS:
        return cv2.VideoCapture(index, cv2.CAP_DSHOW)
    return cv2.VideoCapture(index)


def open_capture(index, width, height, fps):
    import cv2
    cap = _open_capture_raw(index)
    if cap.isOpened():
        # MJPG permite 720p a 25-30 qps na maioria das webcams USB.
        cap.set(cv2.CAP_PROP_FOURCC, cv2.VideoWriter_fourcc(*"MJPG"))
        cap.set(cv2.CAP_PROP_FRAME_WIDTH, width)
        cap.set(cv2.CAP_PROP_FRAME_HEIGHT, height)
        cap.set(cv2.CAP_PROP_FPS, fps)
        try:
            cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
        except Exception:
            pass
    return cap


# ----------------------------------------------------------------------------
# Câmera
# ----------------------------------------------------------------------------

def _ascii(text):
    import unicodedata
    return unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()


class Camera:
    """Lê a câmera numa thread e guarda o quadro mais recente.
    Se a câmera falhar ou travar, ela é reaberta automaticamente."""

    def __init__(self):
        import numpy as np
        self.np = np
        self.lock = threading.Lock()
        self.name = None
        self.width, self.height, self.fps = 640, 480, 20
        self.frame = None
        self.frame_time = 0.0
        self.seq = 0
        self.gen = 0
        self.state = "Escolha a câmera."
        self._cap = None
        self._reader = None
        self._cache_key = None
        self._cache = None
        threading.Thread(target=self._supervisor, daemon=True).start()

    # ---------- controle ----------

    def select(self, name, width, height, fps):
        with self.lock:
            if (name, width, height, fps) == (self.name, self.width, self.height, self.fps):
                return
            self.name = name
            self.width, self.height, self.fps = width, height, fps
            self.frame = None
            self.frame_time = 0.0
        self._restart()

    def _restart(self):
        with self.lock:
            self.gen += 1
            gen = self.gen
            old = self._reader
            self._reader = threading.Thread(target=self._read_loop, args=(gen, old), daemon=True)
            reader = self._reader
        reader.start()

    def _alive(self, gen):
        return self.gen == gen

    def _wait(self, gen, seconds):
        end = time.time() + seconds
        while time.time() < end and self._alive(gen):
            time.sleep(0.1)

    # ---------- leitura ----------

    def _read_loop(self, gen, old_reader):
        if old_reader is not None:
            old_reader.join(timeout=3)     # espera a câmera anterior ser liberada
        _com_init()
        name = self.name
        if name is None:
            return
        if name == CAMERA_TEST:
            self._test_loop(gen)
            return

        announced = None
        while self._alive(gen):
            try:
                index = camera_index(name)
            except Exception:
                index = None
            if index is None:
                self.state = f"Câmera não encontrada: {name}"
                if announced != "missing":
                    log(f"Câmera \"{name}\" não encontrada. Verifique se está conectada. "
                        "Tentando de novo a cada 3 s…")
                    announced = "missing"
                self._wait(gen, 3)
                continue

            cap = open_capture(index, self.width, self.height, self.fps)
            if not cap.isOpened():
                cap.release()
                self.state = "Não foi possível abrir a câmera (está em uso por outro programa?)"
                if announced != "busy":
                    log(f"Não foi possível abrir a câmera \"{name}\". Ela pode estar em uso "
                        "por outro programa (Zoom, Teams, navegador…) ou bloqueada em "
                        "Configurações > Privacidade > Câmera. Tentando de novo a cada 3 s…")
                    announced = "busy"
                self._wait(gen, 3)
                continue

            with self.lock:
                if not self._alive(gen):
                    cap.release()
                    return
                self._cap = cap

            fails = 0
            first = True
            while self._alive(gen):
                try:
                    ok, frame = cap.read()
                except Exception:
                    ok, frame = False, None
                if ok and frame is not None and frame.size:
                    if first:
                        h, w = frame.shape[:2]
                        log(f"Câmera ligada: {name} ({w}x{h}).")
                        self.state = f"Funcionando ({w}x{h})"
                        first = False
                        announced = None
                    if frame.shape[1] % 2 or frame.shape[0] % 2:
                        frame = frame[: frame.shape[0] // 2 * 2, : frame.shape[1] // 2 * 2]
                    with self.lock:
                        if self._alive(gen):
                            self.frame = frame
                            self.frame_time = time.time()
                            self.seq += 1
                    fails = 0
                else:
                    fails += 1
                    time.sleep(0.05)
                    if fails > 60:   # ~3 s sem imagem
                        log("A câmera parou de enviar imagem. Reabrindo…")
                        self.state = "Reabrindo a câmera…"
                        break

            with self.lock:
                if self._cap is cap:
                    self._cap = None
            try:
                cap.release()
            except Exception:
                pass
            self._wait(gen, 1)

    def _test_loop(self, gen):
        """Imagem de teste (para conferir a transmissão sem câmera)."""
        import cv2
        np = self.np
        n = 0
        self.state = "Imagem de teste"
        while self._alive(gen):
            img = np.zeros((self.height, self.width, 3), np.uint8)
            img[:] = (60, 40, 20)
            x = int((n * 8) % self.width)
            cv2.rectangle(img, (x, 0), (x + 40, self.height), (0, 200, 255), -1)
            cv2.putText(img, f"LiveCam - teste #{n}", (20, 60),
                        cv2.FONT_HERSHEY_SIMPLEX, 1.2, (255, 255, 255), 3)
            with self.lock:
                if self._alive(gen):
                    self.frame = img
                    self.frame_time = time.time()
                    self.seq += 1
            n += 1
            time.sleep(1 / self.fps)

    def _supervisor(self):
        """Se a câmera travar (nenhum quadro há 10 s), força reabrir."""
        while True:
            time.sleep(2)
            with self.lock:
                stuck = (self.name not in (None, CAMERA_TEST) and self._cap is not None
                         and self.frame_time and time.time() - self.frame_time > 10)
                cap = self._cap if stuck else None
                if stuck:
                    self._cap = None
                    self.frame_time = time.time()
            if stuck:
                log("Câmera travada há mais de 10 s. Forçando reabertura…")
                self.state = "Reabrindo a câmera…"
                try:
                    cap.release()
                except Exception:
                    pass
                with self.lock:
                    self._reader = None     # não esperar pela leitura travada
                self._restart()

    # ---------- saída ----------

    def output(self):
        """Quadro a transmitir: imagem atual + data/hora. Se a câmera parou,
        mostra a última imagem escurecida com um aviso."""
        import cv2
        np = self.np
        with self.lock:
            frame, ftime, seq = self.frame, self.frame_time, self.seq
            w, h = self.width, self.height
        now = time.time()
        stale = frame is None or now - ftime > 3
        key = (seq, int(now), stale, w, h)
        if key == self._cache_key and self._cache is not None:
            return self._cache

        if frame is None:
            img = np.zeros((h, w, 3), np.uint8)
            img[:] = (40, 28, 18)
        else:
            img = frame.copy()
        fh, fw = img.shape[:2]
        scale = max(0.5, fw / 1280)

        if stale:
            if frame is not None:
                img = (img * 0.35).astype(np.uint8)
            msg = "Camera reconectando..." if frame is not None else "Aguardando a camera..."
            size = cv2.getTextSize(msg, cv2.FONT_HERSHEY_SIMPLEX, 1.4 * scale, 3)[0]
            org = ((fw - size[0]) // 2, (fh + size[1]) // 2)
            cv2.putText(img, msg, org, cv2.FONT_HERSHEY_SIMPLEX, 1.4 * scale, (255, 255, 255),
                        max(2, int(3 * scale)), cv2.LINE_AA)

        stamp = time.strftime("%d/%m/%Y %H:%M:%S", time.localtime(now))
        org = (int(14 * scale), fh - int(16 * scale))
        cv2.putText(img, stamp, org, cv2.FONT_HERSHEY_SIMPLEX, 0.8 * scale, (0, 0, 0),
                    max(3, int(5 * scale)), cv2.LINE_AA)
        cv2.putText(img, stamp, org, cv2.FONT_HERSHEY_SIMPLEX, 0.8 * scale, (255, 255, 255),
                    max(1, int(2 * scale)), cv2.LINE_AA)

        self._cache_key, self._cache = key, img
        return img


# ----------------------------------------------------------------------------
# Microfone
# ----------------------------------------------------------------------------

def _sd():
    import sounddevice as sd
    return sd


def _wasapi_index(sd):
    for i, api in enumerate(sd.query_hostapis()):
        if "WASAPI" in api["name"]:
            return i
    return None


def list_microphones():
    """Microfones com o nome completo que aparece em Configurações > Som."""
    try:
        sd = _sd()
        api = _wasapi_index(sd) if IS_WINDOWS else None
        if api is None:
            try:
                api = sd.query_devices(kind="input")["hostapi"]
            except Exception:
                api = 0
        names = []
        for d in sd.query_devices():
            if d["max_input_channels"] > 0 and d["hostapi"] == api and d["name"] not in names:
                names.append(d["name"])
        return names
    except Exception as e:
        log(f"Não foi possível listar os microfones ({e}).")
        return []


def _mic_candidates(sd, name):
    """Formas de abrir o microfone, da melhor para a mais simples."""
    devices = list(sd.query_devices())
    out = []
    wasapi = _wasapi_index(sd) if IS_WINDOWS else None

    def add(index, rate, channels, extra=None):
        if index is None or index < 0:
            return
        item = (index, rate, channels, extra)
        if item not in out:
            out.append(item)

    def by_api(api):
        if api is None:
            return None
        if name == MIC_DEFAULT:
            return sd.query_hostapis(api)["default_input_device"]
        for i, d in enumerate(devices):
            if d["hostapi"] == api and d["name"] == name and d["max_input_channels"] > 0:
                return i
        return None

    # 1) WASAPI no formato nativo do aparelho (sempre aceito pelo Windows).
    idx = by_api(wasapi)
    if idx is not None and idx >= 0:
        d = devices[idx]
        add(idx, int(d["default_samplerate"]), max(1, min(2, d["max_input_channels"])))
        try:
            add(idx, AUDIO_RATE, 1, sd.WasapiSettings(auto_convert=True))
        except Exception:
            pass

    # 2) Outros sistemas de áudio com o mesmo nome (o MME corta em 31 letras).
    for i, d in enumerate(devices):
        if d["max_input_channels"] <= 0 or d["hostapi"] == wasapi:
            continue
        if name != MIC_DEFAULT and (d["name"] == name or
                                    (len(d["name"]) >= 20 and name.startswith(d["name"]))):
            for rate in (AUDIO_RATE, 44100, int(d["default_samplerate"])):
                add(i, rate, 1)

    # 3) Microfone padrão.
    if name == MIC_DEFAULT:
        try:
            default_in = sd.default.device[0]
        except Exception:
            default_in = None
        if default_in is not None and default_in >= 0:
            for rate in (AUDIO_RATE, 44100, int(devices[default_in]["default_samplerate"])):
                add(default_in, rate, 1)
    return out


class Microphone:
    """Captura o microfone numa thread e entrega blocos de 20 ms (48 kHz mono)
    para os espectadores. Se o microfone parar, é reaberto automaticamente."""

    def __init__(self):
        import numpy as np
        self.np = np
        self.name = None
        self.gen = 0
        self.loop = None          # laço asyncio da transmissão
        self.queues = set()
        self.level = 0.0
        self.last = 0.0
        self.state = "Sem áudio"
        self._buffer = np.zeros(0, np.int16)
        self._thread = None

    def select(self, name):
        if name == self.name and self._thread is not None:
            return
        self.name = name
        self.gen += 1
        gen = self.gen
        old = self._thread
        self._thread = threading.Thread(target=self._run, args=(gen, old), daemon=True)
        self._thread.start()

    def _alive(self, gen):
        return self.gen == gen

    def _wait(self, gen, seconds):
        end = time.time() + seconds
        while time.time() < end and self._alive(gen):
            time.sleep(0.1)

    # ---------- entrega ----------

    def _push(self, data):
        for q in list(self.queues):
            if q.full():
                try:
                    q.get_nowait()
                except asyncio.QueueEmpty:
                    pass
            q.put_nowait(data)

    def _deliver_block(self, block):
        loop = self.loop
        if loop is None or not self.queues:
            return
        try:
            loop.call_soon_threadsafe(self._push, block)
        except RuntimeError:
            pass

    def _process(self, indata, rate, gen):
        """Converte para mono 48 kHz, mede o volume e divide em blocos de 20 ms."""
        if not self._alive(gen):
            return
        np = self.np
        self.last = time.time()
        x = indata.astype(np.float32)
        if x.ndim == 2:
            x = x.mean(axis=1)
        if rate != AUDIO_RATE and len(x):
            n_out = int(round(len(x) * AUDIO_RATE / rate))
            x = np.interp(np.linspace(0, len(x) - 1, n_out), np.arange(len(x)), x)
        rms = float(np.sqrt(np.mean(np.square(x)))) / 32768 if len(x) else 0.0
        self.level = max(rms, self.level * 0.8)
        data = np.clip(x, -32768, 32767).astype(np.int16)
        buf = np.concatenate([self._buffer, data])
        while len(buf) >= AUDIO_BLOCK:
            self._deliver_block(buf[:AUDIO_BLOCK].copy())
            buf = buf[AUDIO_BLOCK:]
        self._buffer = buf

    # ---------- captura ----------

    def _run(self, gen, old):
        if old is not None:
            old.join(timeout=3)
        name = self.name
        self._buffer = self.np.zeros(0, self.np.int16)
        if name in (None, MIC_NONE):
            self.state = "Sem áudio"
            self.level = 0.0
            return
        if name == CAMERA_TEST:
            self._test_tone(gen)
            return

        announced = False
        while self._alive(gen):
            stream, err = None, None
            try:
                sd = _sd()
                candidates = _mic_candidates(sd, name)
            except Exception as e:
                candidates, err = [], e
            for index, rate, channels, extra in candidates:
                try:
                    stream = sd.InputStream(
                        samplerate=rate, channels=channels, dtype="int16",
                        blocksize=rate // 50, device=index, extra_settings=extra,
                        callback=lambda indata, frames, t, status, r=rate:
                            self._process(indata, r, gen),
                    )
                    stream.start()
                    break
                except Exception as e:
                    err = e
                    stream = None
            if stream is None:
                self.state = "Microfone indisponível"
                self.level = 0.0
                if not announced:
                    log(f"Microfone \"{name}\" indisponível ({err or 'não encontrado'}). "
                        "Tentando de novo a cada 5 s…")
                    announced = True
                self._wait(gen, 5)
                continue

            log(f"Microfone ligado: {name}.")
            self.state = "Funcionando"
            announced = False
            self.last = time.time()
            while self._alive(gen) and stream.active and time.time() - self.last < 3:
                time.sleep(0.2)
                self.level *= 0.85
            try:
                stream.close()
            except Exception:
                pass
            if self._alive(gen):
                log("O microfone parou. Reabrindo…")
                self.state = "Reabrindo o microfone…"
                self._wait(gen, 1)
        self.level = 0.0

    def _test_tone(self, gen):
        np = self.np
        self.state = "Tom de teste"
        n = 0
        start = time.monotonic()
        while self._alive(gen):
            t = (np.arange(AUDIO_BLOCK) + n * AUDIO_BLOCK) / AUDIO_RATE
            self._process((np.sin(2 * np.pi * 440 * t) * 3000).astype(np.int16), AUDIO_RATE, gen)
            n += 1
            delay = start + n * 0.02 - time.monotonic()
            if delay > 0:
                time.sleep(delay)


# ----------------------------------------------------------------------------
# Trilhas WebRTC
# ----------------------------------------------------------------------------

def make_tracks(camera, mic):
    import av
    from aiortc import MediaStreamTrack
    from aiortc.mediastreams import MediaStreamError

    class CameraTrack(MediaStreamTrack):
        kind = "video"

        def __init__(self):
            super().__init__()
            self.t0 = time.monotonic()
            self.next = self.t0

        async def recv(self):
            if self.readyState != "live":
                raise MediaStreamError
            interval = 1.0 / max(1, camera.fps)
            now = time.monotonic()
            if self.next > now:
                await asyncio.sleep(self.next - now)
            elif now - self.next > 1:
                self.next = now
            self.next += interval
            frame = av.VideoFrame.from_ndarray(camera.output(), format="bgr24")
            frame.pts = int((time.monotonic() - self.t0) * 90000)
            frame.time_base = fractions.Fraction(1, 90000)
            return frame

    class MicTrack(MediaStreamTrack):
        kind = "audio"

        def __init__(self):
            super().__init__()
            self.queue = asyncio.Queue(maxsize=10)
            mic.queues.add(self.queue)
            self.samples = 0
            self.start_time = None

        async def recv(self):
            import numpy as np
            if self.readyState != "live":
                raise MediaStreamError
            if self.start_time is None:
                self.start_time = time.monotonic()
            target = self.start_time + self.samples / AUDIO_RATE
            delay = target - time.monotonic()
            if delay > 0:
                await asyncio.sleep(delay)
            elif delay < -0.5:
                self.start_time = time.monotonic() - self.samples / AUDIO_RATE

            while self.queue.qsize() > 3:          # mantém a latência baixa
                self.queue.get_nowait()
            try:
                data = self.queue.get_nowait()
            except asyncio.QueueEmpty:
                data = np.zeros(AUDIO_BLOCK, np.int16)   # silêncio se faltar som

            frame = av.AudioFrame.from_ndarray(data.reshape(1, -1), format="s16", layout="mono")
            frame.sample_rate = AUDIO_RATE
            frame.pts = self.samples
            frame.time_base = fractions.Fraction(1, AUDIO_RATE)
            self.samples += AUDIO_BLOCK
            return frame

        def stop(self):
            mic.queues.discard(self.queue)
            super().stop()

    return CameraTrack, MicTrack


# ----------------------------------------------------------------------------
# Servidores de "apresentação" (só trocam mensagens curtas e criptografadas;
# o vídeo não passa por eles). São usados vários ao mesmo tempo.
# ----------------------------------------------------------------------------

def parse_servers(specs):
    out = []
    for spec in specs:
        kind, _, url = spec.partition(":")
        if kind in ("mqtt", "peerjs") and url.startswith(("ws://", "wss://")):
            out.append((kind, url))
    return out


def server_name(url):
    return url.split("://", 1)[-1].split("/", 1)[0].split(":", 1)[0]


def topic_prefix(room):
    tag = hashlib.sha256(("livecam-topic:" + room).encode()).hexdigest()[:32]
    return "livecam2/" + tag


def enc_key(key):
    return hmac.new(key, b"livecam-v2-enc", hashlib.sha256).digest()


def seal(ek, vid, obj):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    iv = secrets.token_bytes(12)
    ct = AESGCM(ek).encrypt(iv, json.dumps(obj).encode(), vid.encode())
    return b64(iv + ct)


def unseal(ek, vid, text):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    raw = base64.b64decode(text)
    return json.loads(AESGCM(ek).decrypt(raw[:12], raw[12:], vid.encode()))


class Link:
    """Conexão com um servidor, com reconexão automática."""

    def __init__(self, url, on_envelope):
        self.url = url
        self.name = server_name(url)
        self.on_envelope = on_envelope
        self.online = False
        self.ws = None
        self._failures = 0

    def _failed(self, e):
        self._failures += 1
        if self._failures in (1, 10) or self._failures % 60 == 0:
            log(f"Servidor {self.name}: sem conexão ({type(e).__name__}). Tentando de novo…")

    def _went_online(self):
        self.online = True
        self._failures = 0
        log(f"Servidor {self.name}: conectado.")

    def _went_offline(self):
        if self.online:
            log(f"Servidor {self.name}: conexão caiu. Reconectando…")
        self.online = False
        self.ws = None


class PeerLink(Link):
    """Servidor PeerJS (0.peerjs.com)."""

    def __init__(self, url, room, token, on_envelope):
        super().__init__(url, on_envelope)
        if not url.endswith("/"):
            url += "/"
        self.ws_url = (f"{url}peerjs?key=peerjs&id=livecam-{room}"
                       f"&token={token}&version=1.5.5")

    async def send(self, address, env):
        ws = self.ws
        if ws is not None:
            try:
                await ws.send(json.dumps({"type": "ANSWER", "dst": address, "payload": env}))
            except Exception:
                pass

    async def _heartbeat(self, ws):
        while True:
            await asyncio.sleep(5)
            await ws.send(json.dumps({"type": "HEARTBEAT"}))

    async def run(self):
        import websockets
        while True:
            hb = None
            wait = 10
            try:
                async with websockets.connect(self.ws_url, open_timeout=20, ping_interval=20,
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
                            self._went_online()
                        elif kind == "ID-TAKEN":
                            wait = 20
                            break
                        elif kind == "OFFER" and msg.get("src") and isinstance(
                                msg.get("payload"), dict):
                            self.on_envelope(msg["payload"], self, msg["src"])
            except asyncio.CancelledError:
                raise
            except Exception as e:
                self._failed(e)
            finally:
                if hb:
                    hb.cancel()
                self._went_offline()
            await asyncio.sleep(wait)


def _mqtt_len(n):
    out = bytearray()
    while True:
        b = n % 128
        n //= 128
        if n:
            b |= 0x80
        out.append(b)
        if not n:
            return bytes(out)


def _mqtt_str(text):
    b = text.encode()
    return len(b).to_bytes(2, "big") + b


def _mqtt_packet(first, body):
    return bytes([first]) + _mqtt_len(len(body)) + body


class MqttLink(Link):
    """Servidor MQTT público (por WebSocket seguro)."""

    def __init__(self, url, prefix, on_envelope):
        super().__init__(url, on_envelope)
        self.prefix = prefix
        self.host_topic = prefix + "/h"

    async def send(self, address, env):
        ws = self.ws
        if ws is not None:
            try:
                body = _mqtt_str(address) + json.dumps(env).encode()
                await ws.send(_mqtt_packet(0x30, body))
            except Exception:
                pass

    async def _pinger(self, ws):
        while True:
            await asyncio.sleep(20)
            await ws.send(bytes([0xC0, 0]))

    def _packets(self, buf):
        """Separa os pacotes MQTT completos que estão no buffer."""
        out = []
        while len(buf) >= 2:
            length, mult, i, done = 0, 1, 1, False
            while i < len(buf) and i <= 4:
                b = buf[i]
                i += 1
                length += (b & 127) * mult
                mult *= 128
                if not b & 0x80:
                    done = True
                    break
            if not done or len(buf) < i + length:
                break
            out.append((buf[0], bytes(buf[i:i + length])))
            del buf[:i + length]
        return out

    async def run(self):
        import websockets
        while True:
            pinger = None
            try:
                async with websockets.connect(self.url, subprotocols=["mqtt"], open_timeout=20,
                                              ping_interval=None, max_size=2 ** 22) as ws:
                    client_id = "lch" + secrets.token_hex(8)
                    await ws.send(_mqtt_packet(0x10, _mqtt_str("MQTT") + bytes([4, 0x02, 0, 60])
                                               + _mqtt_str(client_id)))
                    buf = bytearray()
                    while True:
                        data = await asyncio.wait_for(ws.recv(), timeout=90)
                        if isinstance(data, str):
                            data = data.encode()
                        buf.extend(data)
                        for first, body in self._packets(buf):
                            kind = first >> 4
                            if kind == 2:                     # CONNACK
                                if len(body) < 2 or body[1] != 0:
                                    raise ConnectionError(f"recusado (código {body[1:2].hex()})")
                                await ws.send(_mqtt_packet(0x82, b"\x00\x01"
                                                           + _mqtt_str(self.host_topic) + b"\x00"))
                            elif kind == 9:                   # SUBACK
                                self.ws = ws
                                self._went_online()
                                pinger = asyncio.create_task(self._pinger(ws))
                            elif kind == 3:                   # PUBLISH
                                qos = (first >> 1) & 3
                                tlen = int.from_bytes(body[:2], "big")
                                topic = body[2:2 + tlen].decode(errors="replace")
                                start = 2 + tlen + (2 if qos else 0)
                                if topic != self.host_topic:
                                    continue
                                try:
                                    env = json.loads(body[start:])
                                except ValueError:
                                    continue
                                vid = env.get("from") if isinstance(env, dict) else None
                                if isinstance(vid, str) and re.fullmatch(r"[0-9a-f]{24}", vid):
                                    self.on_envelope(env, self, f"{self.prefix}/v/{vid}")
            except asyncio.CancelledError:
                raise
            except Exception as e:
                self._failed(e)
            finally:
                if pinger:
                    pinger.cancel()
                self._went_offline()
            await asyncio.sleep(10)


# ----------------------------------------------------------------------------
# Transmissor
# ----------------------------------------------------------------------------

class Viewer:
    def __init__(self, vid, link, address):
        self.id = vid
        self.link = link
        self.address = address
        self.pc = None
        self.connected = False
        self.since = time.time()
        self.last_seen = time.time()


class Host:
    def __init__(self, cfg, camera, mic, servers):
        self.set_key(cfg["key"])
        self.camera = camera
        self.mic = mic
        self.turn = cfg.get("turn") or []
        if isinstance(self.turn, dict):
            self.turn = [self.turn]
        self.viewers = {}
        self.seen = {}          # pedidos já atendidos (evita repetição)
        self.denied = {}
        self.tasks = set()
        self.CameraTrack, self.MicTrack = make_tracks(camera, mic)
        prefix = topic_prefix(cfg["room"])
        self.links = []
        for kind, url in servers:
            if kind == "mqtt":
                self.links.append(MqttLink(url, prefix, self._on_envelope))
            else:
                self.links.append(PeerLink(url, cfg["room"], cfg["token"], self._on_envelope))

    def set_key(self, key_hex):
        self.ek = enc_key(bytes.fromhex(key_hex))

    def online_count(self):
        return sum(1 for link in self.links if link.online)

    def watching(self):
        return len(self.viewers)

    def _on_envelope(self, env, link, address):
        task = asyncio.ensure_future(self._handle(env, link, address))
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    async def _send(self, v, obj):
        obj["dir"] = "h"
        obj["vid"] = v.id
        await v.link.send(v.address, {"v": 2, "c": seal(self.ek, v.id, obj)})

    def _ice_for_viewer(self):
        servers = [{"urls": url} for url in STUN_SERVERS]
        for t in self.turn:
            if isinstance(t, dict) and t.get("urls"):
                servers.append({k: t[k] for k in ("urls", "username", "credential") if k in t})
        return servers

    async def _handle(self, env, link, address):
        if not isinstance(env, dict) or env.get("v") != 2:
            return
        vid, c = env.get("from"), env.get("c")
        if not isinstance(vid, str) or not re.fullmatch(r"[0-9a-f]{24}", vid) or not c:
            return
        try:
            msg = unseal(self.ek, vid, c)
        except Exception:
            # Não deu para abrir: a senha digitada está errada.
            if vid not in self.denied:
                self.denied[vid] = time.time()
                log("Tentativa com senha incorreta recusada.")
            await link.send(address, {"v": 2, "denied": True})
            return
        if not isinstance(msg, dict) or msg.get("vid") != vid or msg.get("dir") != "v":
            return
        step = msg.get("t")

        try:
            if step == "hello":
                if vid in self.seen:          # mesmo pedido chegando por outro servidor
                    return
                self.seen[vid] = time.time()
                v = Viewer(vid, link, address)
                if self.watching() >= MAX_VIEWERS:
                    log(f"Espectador recusado: limite de {MAX_VIEWERS} atingido.")
                    await self._send(v, {"t": "full"})
                    return
                self.viewers[vid] = v
                log(f"Senha correta (via {link.name}). Conectando o vídeo de um espectador…")
                await self._start_media(v)

            elif step == "answer":
                v = self.viewers.get(vid)
                if v and v.pc and v.pc.signalingState == "have-local-offer":
                    from aiortc import RTCSessionDescription
                    await v.pc.setRemoteDescription(
                        RTCSessionDescription(sdp=msg.get("sdp", ""), type="answer"))

            elif step == "bye":
                await self.drop(vid)
        except Exception as e:
            log(f"Erro ao atender espectador: {e}")
            await self.drop(vid, quiet=True)

    async def _start_media(self, v):
        from aiortc import RTCConfiguration, RTCIceServer, RTCPeerConnection

        ice = [RTCIceServer(urls=url) for url in STUN_SERVERS]
        for t in self.turn:
            if isinstance(t, dict) and t.get("urls"):
                ice.append(RTCIceServer(urls=t["urls"], username=t.get("username"),
                                        credential=t.get("credential")))
        pc = RTCPeerConnection(RTCConfiguration(iceServers=ice))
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
                v.connected = True
                v.last_seen = time.time()
                log(f"Espectador assistindo ({self.watching()} de {MAX_VIEWERS}).")
            elif pc.connectionState in ("failed", "closed"):
                if not v.connected:
                    log("Não foi possível ligar o vídeo direto com um espectador "
                        "(a rede bloqueou a conexão). Ele vai tentar de novo.")
                await self.drop(v.id)

        pc.addTrack(self.CameraTrack())
        if self.mic.name not in (None, MIC_NONE):
            pc.addTrack(self.MicTrack())

        await pc.setLocalDescription(await pc.createOffer())
        v.last_seen = time.time()
        await self._send(v, {"t": "offer", "sdp": pc.localDescription.sdp,
                             "ice": self._ice_for_viewer()})

    async def drop(self, vid, quiet=False):
        v = self.viewers.pop(vid, None)
        if not v:
            return
        if v.pc:
            try:
                await v.pc.close()
            except Exception:
                pass
        if v.connected and not quiet:
            log(f"Espectador saiu ({self.watching()} de {MAX_VIEWERS}).")

    async def watchdog(self):
        last_status = time.time()
        while True:
            await asyncio.sleep(5)
            now = time.time()
            for vid, v in list(self.viewers.items()):
                if not v.connected and now - v.since > 40:
                    await self.drop(vid, quiet=True)
                elif v.connected and now - v.last_seen > 30:
                    await self.drop(vid)
            for table in (self.seen, self.denied):
                for vid, t in list(table.items()):
                    if now - t > 7200:
                        del table[vid]
            if now - last_status > 600:
                last_status = now
                log(f"Situação: {self.online_count()} de {len(self.links)} servidores "
                    f"conectados, {self.watching()} espectador(es).")

    async def run(self):
        await asyncio.gather(self.watchdog(), *(link.run() for link in self.links))

    async def shutdown(self):
        for vid, v in list(self.viewers.items()):
            try:
                await self._send(v, {"t": "bye"})
            except Exception:
                pass
            await self.drop(vid, quiet=True)


class Engine:
    """Roda a transmissão (asyncio) numa thread separada da janela."""

    def __init__(self, cfg, camera, mic, servers):
        self.cfg = cfg
        self.camera = camera
        self.mic = mic
        self.servers = servers
        self.host = None
        self.loop = None
        self.thread = None
        self._stop = None

    @property
    def running(self):
        return self.thread is not None and self.thread.is_alive()

    @property
    def online(self):
        return bool(self.host and self.host.online_count())

    def servers_text(self):
        if not self.host:
            return ""
        return f"Servidores de conexão: {self.host.online_count()} de {len(self.host.links)}"

    def watching(self):
        return self.host.watching() if self.host else 0

    def set_key(self, key_hex):
        if self.host:
            self.host.set_key(key_hex)

    def start(self):
        if self.running:
            return
        self.thread = threading.Thread(target=self._thread, daemon=True)
        self.thread.start()

    def stop(self):
        if not self.running:
            return
        for _ in range(40):
            if self.loop is not None and self._stop is not None:
                break
            time.sleep(0.05)
        try:
            self.loop.call_soon_threadsafe(self._stop.set)
        except Exception:
            pass
        self.thread.join(timeout=8)

    def _thread(self):
        # O laço "selector" é o mais estável para UDP (WebRTC) no Windows.
        loop = asyncio.SelectorEventLoop() if IS_WINDOWS else asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        self.loop = loop
        self.mic.loop = loop
        try:
            loop.run_until_complete(self._main())
        except Exception as e:
            log(f"Erro na transmissão: {e}")
        finally:
            self.mic.loop = None
            self.host = None
            try:
                loop.close()
            except Exception:
                pass

    async def _main(self):
        self._stop = asyncio.Event()
        names = ", ".join(server_name(url) for _k, url in self.servers)
        log(f"Transmissão iniciada. Conectando aos servidores ({names})…")
        while not self._stop.is_set():
            host = Host(self.cfg, self.camera, self.mic, self.servers)
            self.host = host
            work = asyncio.ensure_future(host.run())
            stopper = asyncio.ensure_future(self._stop.wait())
            await asyncio.wait({work, stopper}, return_when=asyncio.FIRST_COMPLETED)
            if self._stop.is_set():
                # Avisa os espectadores enquanto os servidores ainda estão conectados.
                await host.shutdown()
                await asyncio.sleep(0.3)
                for link in host.links:
                    link.online = False
            work.cancel()
            stopper.cancel()
            try:
                await work
            except BaseException as e:
                if not isinstance(e, asyncio.CancelledError):
                    log(f"Erro inesperado ({e}). Reiniciando a transmissão em 5 s…")
            await host.shutdown()
            if not self._stop.is_set():
                try:
                    await asyncio.wait_for(self._stop.wait(), 5)
                except asyncio.TimeoutError:
                    pass
        log("Transmissão parada.")


# ----------------------------------------------------------------------------
# Janela
# ----------------------------------------------------------------------------

class App:
    def __init__(self, args):
        import tkinter as tk
        from tkinter import ttk

        self.tk = tk
        self.ttk = ttk
        self.args = args
        self.cfg = load_config()
        save_config(self.cfg)

        self.camera = Camera()
        self.mic = Microphone()
        self.engine = Engine(self.cfg, self.camera, self.mic, server_list(self.cfg, args))
        self._photo = None
        self._tick = 0

        root = self.root = tk.Tk()
        root.title(APP_NAME)
        root.minsize(860, 560)
        root.protocol("WM_DELETE_WINDOW", self.on_close)
        root.report_callback_exception = self._tk_error
        style = ttk.Style(root)
        try:
            if IS_WINDOWS:
                style.theme_use("vista")
        except Exception:
            pass
        style.configure("Title.TLabel", font=("Segoe UI", 16, "bold"))
        style.configure("Step.TLabel", font=("Segoe UI", 10, "bold"))
        style.configure("Hint.TLabel", foreground="#555555")
        style.configure("Big.TButton", font=("Segoe UI", 11, "bold"), padding=8)

        self._build()
        self._load_devices(first=True)
        self._apply_quality()
        self._refresh_password_label()

        if self.cfg.get("key") and self.cfg.get("transmitting", True):
            self.root.after(800, self.start)
        elif not self.cfg.get("key"):
            log("Bem-vindo! Escolha a câmera e o microfone, crie a senha e clique em "
                "\"Iniciar transmissão\".")

        self.root.after(200, self._poll)
        self.root.after(1000, self._keep_awake_timer)

    # ---------- montagem ----------

    def _build(self):
        tk, ttk = self.tk, self.ttk
        root = self.root

        top = ttk.Frame(root, padding=(14, 12, 14, 4))
        top.pack(fill="x")
        ttk.Label(top, text="LiveCam Transmissor", style="Title.TLabel").pack(side="left")
        self.status = tk.Label(top, text="PARADO", font=("Segoe UI", 12, "bold"),
                               fg="white", bg="#777777", padx=14, pady=6)
        self.status.pack(side="right")
        self.servers_state = ttk.Label(top, text="", style="Hint.TLabel")
        self.servers_state.pack(side="right", padx=10)

        body = ttk.Frame(root, padding=(14, 6))
        body.pack(fill="both", expand=True)
        body.columnconfigure(0, weight=0)
        body.columnconfigure(1, weight=1)

        # Pré-visualização
        left = ttk.Frame(body)
        left.grid(row=0, column=0, sticky="n", padx=(0, 16))
        box = tk.Frame(left, bg="#101622", width=PREVIEW_W, height=PREVIEW_H)
        box.pack()
        box.pack_propagate(False)
        self.preview = tk.Label(box, bg="#101622")
        self.preview.pack(fill="both", expand=True)
        self.cam_state = ttk.Label(left, text="", style="Hint.TLabel")
        self.cam_state.pack(anchor="w", pady=(4, 0))
        ttk.Label(left, text="Esta é a imagem que os espectadores veem.",
                  style="Hint.TLabel").pack(anchor="w")

        # Configurações
        right = ttk.Frame(body)
        right.grid(row=0, column=1, sticky="nsew")
        right.columnconfigure(0, weight=1)
        r = 0

        ttk.Label(right, text="1. Câmera", style="Step.TLabel").grid(row=r, column=0, sticky="w")
        r += 1
        row = ttk.Frame(right)
        row.grid(row=r, column=0, sticky="ew")
        row.columnconfigure(0, weight=1)
        self.cam_var = tk.StringVar()
        self.cam_box = ttk.Combobox(row, textvariable=self.cam_var, state="readonly")
        self.cam_box.grid(row=0, column=0, sticky="ew")
        self.cam_box.bind("<<ComboboxSelected>>", lambda e: self._camera_changed())
        ttk.Button(row, text="Atualizar lista", command=self._load_devices).grid(
            row=0, column=1, padx=(6, 0))
        r += 1
        ttk.Label(right, text="Os nomes são os mesmos do Windows. Confira a imagem à esquerda.",
                  style="Hint.TLabel").grid(row=r, column=0, sticky="w", pady=(2, 10))
        r += 1

        ttk.Label(right, text="2. Microfone", style="Step.TLabel").grid(row=r, column=0, sticky="w")
        r += 1
        self.mic_var = tk.StringVar()
        self.mic_box = ttk.Combobox(right, textvariable=self.mic_var, state="readonly")
        self.mic_box.grid(row=r, column=0, sticky="ew")
        self.mic_box.bind("<<ComboboxSelected>>", lambda e: self._mic_changed())
        r += 1
        row = ttk.Frame(right)
        row.grid(row=r, column=0, sticky="ew", pady=(4, 0))
        row.columnconfigure(1, weight=1)
        ttk.Label(row, text="Volume:").grid(row=0, column=0, padx=(0, 6))
        self.level = ttk.Progressbar(row, maximum=100)
        self.level.grid(row=0, column=1, sticky="ew")
        r += 1
        self.mic_state = ttk.Label(right, text="Fale algo: a barra deve se mexer.",
                                   style="Hint.TLabel")
        self.mic_state.grid(row=r, column=0, sticky="w", pady=(2, 10))
        r += 1

        ttk.Label(right, text="3. Qualidade", style="Step.TLabel").grid(row=r, column=0, sticky="w")
        r += 1
        self.q_var = tk.StringVar(value=QUALITIES[self.cfg["quality"]][0])
        self.q_box = ttk.Combobox(right, textvariable=self.q_var, state="readonly",
                                  values=[v[0] for v in QUALITIES.values()])
        self.q_box.grid(row=r, column=0, sticky="ew", pady=(0, 10))
        self.q_box.bind("<<ComboboxSelected>>", lambda e: self._quality_changed())
        r += 1

        ttk.Label(right, text="4. Senha para assistir", style="Step.TLabel").grid(
            row=r, column=0, sticky="w")
        r += 1
        row = ttk.Frame(right)
        row.grid(row=r, column=0, sticky="ew")
        row.columnconfigure(0, weight=1)
        self.pw_var = tk.StringVar()
        self.pw_entry = ttk.Entry(row, textvariable=self.pw_var, show="•")
        self.pw_entry.grid(row=0, column=0, sticky="ew")
        self.pw_entry.bind("<Return>", lambda e: self._save_password())
        self.show_pw = tk.BooleanVar(value=False)
        ttk.Checkbutton(row, text="Mostrar", variable=self.show_pw,
                        command=lambda: self.pw_entry.configure(
                            show="" if self.show_pw.get() else "•")).grid(row=0, column=1, padx=6)
        ttk.Button(row, text="Salvar senha", command=self._save_password).grid(row=0, column=2)
        r += 1
        self.pw_state = ttk.Label(right, text="", style="Hint.TLabel")
        self.pw_state.grid(row=r, column=0, sticky="w", pady=(2, 12))
        r += 1

        self.go = ttk.Button(right, text="▶  Iniciar transmissão", style="Big.TButton",
                             command=self.toggle)
        self.go.grid(row=r, column=0, sticky="ew")
        r += 1

        # Link
        link = ttk.LabelFrame(root, text=" Link para os espectadores (envie junto com a senha) ",
                              padding=10)
        link.pack(fill="x", padx=14, pady=(8, 4))
        link.columnconfigure(0, weight=1)
        self.link_var = tk.StringVar(value=viewer_link(self.cfg))
        ttk.Entry(link, textvariable=self.link_var, state="readonly").grid(
            row=0, column=0, sticky="ew")
        ttk.Button(link, text="Copiar", command=self._copy_link).grid(row=0, column=1, padx=6)
        ttk.Button(link, text="Abrir no navegador", command=self._open_link).grid(row=0, column=2)

        # Atalhos para o Windows
        win = ttk.Frame(root, padding=(14, 2))
        win.pack(fill="x")
        ttk.Label(win, text="Configurações do Windows:", style="Hint.TLabel").pack(side="left")
        for text, page in (("Câmeras", "camera"), ("Som / microfones", "sound"),
                           ("Permissão da câmera", "privacy-webcam"),
                           ("Permissão do microfone", "privacy-microphone")):
            ttk.Button(win, text=text, command=lambda p=page: open_windows_settings(p)).pack(
                side="left", padx=(6, 0))

        ttk.Label(root, text="Pode bloquear o computador (Windows + L): a transmissão continua. "
                             "Não feche esta janela; pode minimizar.",
                  style="Hint.TLabel").pack(pady=(6, 0))

        # Registro
        logf = ttk.LabelFrame(root, text=" Acontecimentos ", padding=6)
        logf.pack(fill="both", expand=False, padx=14, pady=(6, 12))
        self.log_text = tk.Text(logf, height=6, wrap="word", font=("Consolas", 9),
                                bg="#f6f7f9", relief="flat", state="disabled")
        self.log_text.pack(fill="both", expand=True)


    # ---------- dispositivos ----------

    def _load_devices(self, first=False):
        try:
            cams = list_cameras()
        except Exception as e:
            log(f"Erro ao procurar câmeras ({e}).")
            cams = []
        if self.args.teste:
            cams = [CAMERA_TEST] + cams
        if not cams:
            log("Nenhuma câmera encontrada. Conecte a webcam e clique em \"Atualizar lista\".")
        self.cam_box["values"] = cams

        wanted = self.cfg.get("camera_name")
        if wanted not in cams:
            # Configuração antiga guardava só o número da câmera.
            old = self.cfg.get("camera")
            if wanted is None and isinstance(old, int) and 0 <= old < len(cams):
                wanted = cams[old]
            elif self.args.teste:
                wanted = CAMERA_TEST
            elif cams and wanted is None:
                wanted = cams[0]
        if wanted:
            self.cam_var.set(wanted)
            self._camera_changed(save=first is False or self.cfg.get("camera_name") != wanted)

        if first:
            mics = list_microphones()
            values = [MIC_DEFAULT] + mics + [MIC_NONE]
            if self.args.teste:
                values = [CAMERA_TEST] + values
            self.mic_box["values"] = values
            m = self.cfg.get("mic_name")
            if self.args.teste and m == MIC_DEFAULT and not mics:
                m = CAMERA_TEST
            if m not in values:
                if m:
                    log(f"O microfone \"{m}\" não está conectado agora; "
                        "usando o microfone padrão do Windows.")
                m = MIC_DEFAULT
            self.mic_var.set(m)
            self.mic.select(m)

    def _camera_changed(self, save=True):
        name = self.cam_var.get()
        if not name:
            return
        _l, w, h, fps = QUALITIES[self.cfg["quality"]]
        self.camera.select(name, w, h, fps)
        if save and self.cfg.get("camera_name") != name:
            self.cfg["camera_name"] = name
            save_config(self.cfg)
            log(f"Câmera escolhida: {name}")

    def _mic_changed(self):
        name = self.mic_var.get()
        self.mic.select(name)
        if self.cfg.get("mic_name") != name:
            self.cfg["mic_name"] = name
            save_config(self.cfg)
            log(f"Microfone escolhido: {name}")
            if self.engine.running:
                log("A troca de microfone vale para quem entrar a partir de agora.")

    def _apply_quality(self):
        self._camera_changed(save=False)

    def _quality_changed(self):
        label = self.q_var.get()
        for key, (lbl, *_r) in QUALITIES.items():
            if lbl == label:
                self.cfg["quality"] = key
        save_config(self.cfg)
        self._camera_changed(save=False)
        log(f"Qualidade: {label}")

    # ---------- senha ----------

    def _refresh_password_label(self):
        if self.cfg.get("key"):
            self.pw_state.configure(text="✔ Senha definida. Para trocar, digite outra e salve.")
        else:
            self.pw_state.configure(text="Crie uma senha (mínimo 8 caracteres).")

    def _save_password(self, quiet=False):
        from tkinter import messagebox
        pw = self.pw_var.get()
        if not pw:
            return bool(self.cfg.get("key"))
        if len(pw) < 8:
            messagebox.showwarning(APP_NAME, "A senha precisa ter pelo menos 8 caracteres.")
            return False
        self.cfg["key"] = derive_key(pw, self.cfg["room"]).hex()
        save_config(self.cfg)
        self.engine.set_key(self.cfg["key"])
        self.pw_var.set("")
        self._refresh_password_label()
        log("Senha salva. (A senha em si não fica guardada no computador.)")
        return True

    # ---------- transmissão ----------

    def toggle(self):
        if self.engine.running:
            self.stop()
        else:
            self.start()

    def start(self):
        from tkinter import messagebox
        if not self._save_password():
            if not self.cfg.get("key"):
                messagebox.showinfo(APP_NAME, "Crie uma senha (passo 4) antes de iniciar.")
                self.pw_entry.focus_set()
            return
        if not self.cam_var.get():
            messagebox.showinfo(APP_NAME, "Escolha a câmera (passo 1) antes de iniciar.")
            return
        self.cfg["transmitting"] = True
        save_config(self.cfg)
        self.engine.start()

    def stop(self):
        self.cfg["transmitting"] = False
        save_config(self.cfg)
        self.engine.stop()

    # ---------- atualização periódica ----------

    def _poll(self):
        self._tick += 1
        try:
            self._update_status()
            self._update_log()
            self.level["value"] = min(100, (self.mic.level ** 0.5) * 220)
            self.mic_state.configure(text=f"{self.mic.state}. Fale algo: a barra deve se mexer."
                                     if self.mic.state == "Funcionando" else self.mic.state)
            self.cam_state.configure(text="Câmera: " + self.camera.state)
            if self._tick % 2 == 0 and self.root.state() != "iconic":
                self._update_preview()
        finally:
            self.root.after(100 if self._tick % 2 else 150, self._poll)

    def _update_status(self):
        if not self.engine.running:
            text, color, button = "PARADO", "#777777", "▶  Iniciar transmissão"
        elif self.engine.online:
            n = self.engine.watching()
            text = f"● NO AR  —  {n} de {MAX_VIEWERS} assistindo"
            color, button = "#1f8a4c", "■  Parar transmissão"
        else:
            text, color, button = "CONECTANDO AOS SERVIDORES…", "#c77d12", "■  Parar transmissão"
        servers = self.engine.servers_text() if self.engine.running else ""
        if self.servers_state.cget("text") != servers:
            self.servers_state.configure(text=servers)
        if self.status.cget("text") != text:
            self.status.configure(text=text, bg=color)
        if self.go.cget("text") != button:
            self.go.configure(text=button)

    def _update_log(self):
        lines = []
        while True:
            try:
                lines.append(_log_queue.get_nowait())
            except queue.Empty:
                break
        if not lines:
            return
        t = self.log_text
        t.configure(state="normal")
        t.insert("end", "\n".join(lines) + "\n")
        count = int(t.index("end-1c").split(".")[0])
        if count > 400:
            t.delete("1.0", f"{count - 400}.0")
        t.see("end")
        t.configure(state="disabled")

    def _update_preview(self):
        import cv2
        from PIL import Image, ImageTk
        img = self.camera.output()
        h, w = img.shape[:2]
        scale = min(PREVIEW_W / w, PREVIEW_H / h)
        img = cv2.resize(img, (max(2, int(w * scale)), max(2, int(h * scale))),
                         interpolation=cv2.INTER_AREA)
        img = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
        self._photo = ImageTk.PhotoImage(Image.fromarray(img))
        self.preview.configure(image=self._photo)

    def _keep_awake_timer(self):
        keep_awake()
        self.root.after(30000, self._keep_awake_timer)

    # ---------- outros ----------

    def _copy_link(self):
        self.root.clipboard_clear()
        self.root.clipboard_append(self.link_var.get())
        log("Link copiado. Envie o link e a senha para quem vai assistir.")

    def _open_link(self):
        import webbrowser
        webbrowser.open(self.link_var.get())

    def _tk_error(self, exc, val, tb):
        log("Erro na janela: " + "".join(traceback.format_exception(exc, val, tb))[-800:])

    def on_close(self):
        from tkinter import messagebox
        if self.engine.running:
            ok = messagebox.askyesno(
                APP_NAME,
                "Parar a transmissão e fechar o LiveCam?\n\n"
                "Para continuar transmitindo, clique em \"Não\" e apenas minimize a janela.",
                icon="warning", default="no")
            if not ok:
                return
            self.engine.stop()
        self.root.destroy()

    def run(self):
        self.root.mainloop()


# ----------------------------------------------------------------------------
# Principal
# ----------------------------------------------------------------------------

def server_list(cfg, args):
    """Servidores: --servidores (testes), "servers" no config.json ou os padrões."""
    if args.servidores:
        specs = args.servidores.split(",")
    elif isinstance(cfg.get("servers"), list) and cfg["servers"]:
        specs = cfg["servers"]
    else:
        specs = DEFAULT_SERVERS
    return parse_servers(specs) or parse_servers(DEFAULT_SERVERS)


def supervise(argv):
    """Abre a janela e a reabre sozinha se o programa fechar por erro."""
    cmd = [sys.executable, str(Path(__file__).resolve())] + argv
    while True:
        started = time.time()
        try:
            code = subprocess.call(cmd)
        except Exception as e:
            log(f"Não foi possível abrir o transmissor ({e}).")
            code = 1
        if code in (0, EXIT_ALREADY_RUNNING):
            return
        log(f"O transmissor fechou por erro (código {code}). Reabrindo em 5 s…")
        time.sleep(5 if time.time() - started > 30 else 15)


def run_headless(args):
    """Sem janela (para testes): transmite com a configuração salva."""
    cfg = load_config()
    if not cfg.get("key"):
        print("Sem senha configurada. Abra o programa com janela primeiro.")
        return 1
    camera, mic = Camera(), Microphone()
    _l, w, h, fps = QUALITIES[cfg["quality"]]
    camera.select(CAMERA_TEST if args.teste else cfg.get("camera_name"), w, h, fps)
    mic.select(CAMERA_TEST if args.teste else cfg.get("mic_name"))
    engine = Engine(cfg, camera, mic, server_list(cfg, args))
    engine.start()
    print("Link:", viewer_link(cfg))
    try:
        while engine.running:
            time.sleep(1)
    except KeyboardInterrupt:
        engine.stop()
    return 0


def main():
    parser = argparse.ArgumentParser(description=APP_NAME)
    parser.add_argument("--vigia", action="store_true",
                        help="abre a janela e a reabre se fechar por erro")
    parser.add_argument("--configurar", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--teste", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--sem-janela", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--servidores", default=None, help=argparse.SUPPRESS)
    parser.add_argument("--config", default=None, help=argparse.SUPPRESS)
    args = parser.parse_args()

    global CONFIG_FILE
    if args.config:
        CONFIG_FILE = Path(args.config).resolve()

    warnings.filterwarnings("ignore")

    if args.vigia:
        passthrough = [a for a in sys.argv[1:] if a != "--vigia"]
        supervise(passthrough)
        return 0

    try:
        import faulthandler
        faulthandler.enable(open(LOG_FILE, "a", encoding="utf-8"))
    except Exception:
        pass

    if already_running():
        bring_existing_window_to_front()
        return EXIT_ALREADY_RUNNING

    if IS_WINDOWS:
        try:
            import ctypes
            ctypes.windll.shcore.SetProcessDpiAwareness(1)   # janela nítida
        except Exception:
            pass

    windows_protections()

    if args.sem_janela:
        return run_headless(args)

    log("LiveCam Transmissor aberto.")
    App(args).run()
    return 0


if __name__ == "__main__":
    sys.exit(main() or 0)
