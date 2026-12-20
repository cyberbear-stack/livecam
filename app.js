/*
 * Webcam Live — WebRTC + Firebase Realtime Database
 * 1) Preencha firebaseConfig abaixo com os dados do seu projeto.
 * 2) Ative Authentication > Anonymous e Realtime Database.
 */
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getDatabase, ref, set, get, onValue, onChildAdded, onDisconnect, remove, update } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
import { getAuth, signInAnonymously } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";

// Substitua pelos dados de Firebase Console > Configurações do projeto > Seus apps.
const firebaseConfig = {
  apiKey: "COLOQUE_SUA_API_KEY",
  authDomain: "SEU_PROJETO.firebaseapp.com",
  databaseURL: "https://SEU_PROJETO-default-rtdb.firebaseio.com",
  projectId: "SEU_PROJETO",
  appId: "COLOQUE_SEU_APP_ID"
};

const $ = (id) => document.getElementById(id);
const video = $("video");
const notice = $("notice");
const rtcConfig = { iceServers: [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }] };

let db, auth, localStream = null, roomId = null, isBroadcaster = false;
let roomListeners = [], viewerPeers = new Map(), viewerPeer = null, viewerId = null;
let currentRoomRef = null, roomCountUnsub = null;

function message(text, type = "") {
  notice.textContent = text;
  notice.className = "notice" + (type ? " " + type : "");
}
function setStatus(title, status, live = false) {
  $("video-title").textContent = title;
  $("video-status").textContent = status;
  $("live-badge").hidden = !live;
  $("video-placeholder").hidden = !video.paused && !!video.srcObject;
}
function randomId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
}
function parseRoom(value) {
  const trimmed = value.trim();
  if (!trimmed) return "";
  try {
    const url = new URL(trimmed);
    return url.searchParams.get("room") || "";
  } catch {
    return trimmed.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80);
  }
}
function listen(unsub) { roomListeners.push(unsub); }
function clearListeners() {
  roomListeners.forEach(fn => { try { fn(); } catch {} });
  roomListeners = [];
  if (roomCountUnsub) { roomCountUnsub(); roomCountUnsub = null; }
}
async function initFirebase() {
  if (firebaseConfig.apiKey.startsWith("COLOQUE") || firebaseConfig.projectId === "SEU_PROJETO") {
    throw new Error("Configure as credenciais do Firebase no início do arquivo app.js.");
  }
  const app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getDatabase(app);
  await signInAnonymously(auth);
}
const firebaseReady = initFirebase().then(() => message("Conectado ao serviço de sinalização. Pronto para iniciar.", "success"))
  .catch(err => { message(err.message, "error"); throw err; });

$("broadcast-tab").addEventListener("click", () => showTab("broadcast"));
$("watch-tab").addEventListener("click", () => showTab("watch"));
function showTab(which) {
  const broadcast = which === "broadcast";
  $("broadcast-tab").classList.toggle("active", broadcast);
  $("watch-tab").classList.toggle("active", !broadcast);
  $("broadcast-tab").setAttribute("aria-selected", String(broadcast));
  $("watch-tab").setAttribute("aria-selected", String(!broadcast));
  $("broadcast-panel").hidden = !broadcast;
  $("watch-panel").hidden = broadcast;
}

$("start-btn").addEventListener("click", startBroadcast);
$("stop-btn").addEventListener("click", stopBroadcast);
$("join-btn").addEventListener("click", joinBroadcast);
$("copy-btn").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("share-link").value); message("Link copiado.", "success"); }
  catch { $("share-link").select(); document.execCommand("copy"); message("Link copiado.", "success"); }
});

async function startBroadcast() {
  $("start-btn").disabled = true;
  try {
    await firebaseReady;
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("Câmera indisponível. Use HTTPS ou localhost e um navegador atualizado.");
    localStream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } }, audio: true });
    video.srcObject = localStream;
    await video.play().catch(() => {});
    isBroadcaster = true;
    roomId = randomId();
    currentRoomRef = ref(db, `rooms/${roomId}`);
    await set(currentRoomRef, { title: $("stream-title").value.trim() || "Transmissão ao vivo", live: true, createdAt: Date.now() });
    await onDisconnect(ref(db, `rooms/${roomId}/live`)).set(false);
    const link = new URL(location.href);
    link.search = `?room=${roomId}`;
    $("share-link").value = link.toString();
    $("copy-btn").disabled = false;
    $("stop-btn").disabled = false;
    $("start-btn").disabled = true;
    setStatus($("stream-title").value || "Minha transmissão", "Transmitindo sua câmera e microfone", true);
    message("Sua live está ativa. Compartilhe o link público.", "success");
    listen(onChildAdded(ref(db, `rooms/${roomId}/viewers`), snap => {
      if (snap.key) createBroadcasterPeer(snap.key).catch(err => message("Falha ao conectar espectador: " + err.message, "error"));
    }));
    roomCountUnsub = onValue(ref(db, `rooms/${roomId}/viewers`), snap => {
      const count = snap.exists() ? Object.keys(snap.val()).length : 0;
      $("viewer-count").textContent = `${count} espectador${count === 1 ? "" : "es"}`;
    });
  } catch (err) {
    if (localStream) localStream.getTracks().forEach(t => t.stop());
    localStream = null; video.srcObject = null;
    $("start-btn").disabled = false;
    message(err.message || String(err), "error");
  }
}

async function createBroadcasterPeer(id) {
  if (viewerPeers.has(id)) return;
  const peer = new RTCPeerConnection(rtcConfig);
  viewerPeers.set(id, peer);
  const pendingViewerCandidates = [];
  let answerInstalled = false;
  localStream.getTracks().forEach(track => peer.addTrack(track, localStream));
  const base = `rooms/${roomId}/viewers/${id}`;
  peer.onicecandidate = e => { if (e.candidate) set(ref(db, `${base}/hostCandidates/${randomId()}`), e.candidate.toJSON()); };
  peer.onconnectionstatechange = () => {
    if (["failed", "closed"].includes(peer.connectionState)) {
      peer.close(); viewerPeers.delete(id); remove(ref(db, base)).catch(() => {});
    }
  };
  listen(onChildAdded(ref(db, `${base}/viewerCandidates`), snap => {
    if (!snap.exists()) return;
    const candidate = new RTCIceCandidate(snap.val());
    if (!answerInstalled) pendingViewerCandidates.push(candidate);
    else peer.addIceCandidate(candidate).catch(() => {});
  }));
  const offer = await peer.createOffer();
  await peer.setLocalDescription(offer);
  await set(ref(db, `${base}/offer`), { type: offer.type, sdp: offer.sdp });
  listen(onValue(ref(db, `${base}/answer`), async snap => {
    const answer = snap.val();
    if (answer && !peer.currentRemoteDescription) {
      try {
        await peer.setRemoteDescription(new RTCSessionDescription(answer));
        answerInstalled = true;
        for (const candidate of pendingViewerCandidates.splice(0)) {
          await peer.addIceCandidate(candidate).catch(() => {});
        }
      } catch {}
    }
  }));
}

async function joinBroadcast() {
  $("join-btn").disabled = true;
  try {
    await firebaseReady;
    const entered = parseRoom($("room-input").value || new URL(location.href).searchParams.get("room") || "");
    if (!entered) throw new Error("Informe um link ou código de transmissão.");
    roomId = entered;
    const roomRef = ref(db, `rooms/${roomId}`);
    const roomSnap = await get(roomRef);
    if (!roomSnap.exists() || roomSnap.val()?.live !== true) throw new Error("Esta transmissão não existe ou já foi encerrada.");
    const room = roomSnap.val();
    const base = `rooms/${roomId}/viewers/${randomId()}`;
    viewerId = base.split("/").pop();
    const viewerRef = ref(db, base);
    await set(viewerRef, { joinedAt: Date.now() });
    await onDisconnect(viewerRef).remove();
    viewerPeer = new RTCPeerConnection(rtcConfig);
    const pendingHostCandidates = [];
    let offerInstalled = false;
    viewerPeer.ontrack = event => {
      video.srcObject = event.streams[0];
      video.play().catch(() => message("Toque no vídeo para liberar a reprodução de áudio.", ""));
      $("video-placeholder").hidden = true;
      setStatus(room.title || "Transmissão ao vivo", "Conectado à transmissão", true);
    };
    viewerPeer.onicecandidate = e => { if (e.candidate) set(ref(db, `${base}/viewerCandidates/${randomId()}`), e.candidate.toJSON()); };
    listen(onChildAdded(ref(db, `${base}/hostCandidates`), snap => {
      if (!snap.exists()) return;
      const candidate = new RTCIceCandidate(snap.val());
      if (!offerInstalled) pendingHostCandidates.push(candidate);
      else viewerPeer.addIceCandidate(candidate).catch(() => {});
    }));
    const offerSnap = await get(ref(db, `${base}/offer`));
    // Aguarda a oferta ser publicada pelo transmissor.
    let offer = offerSnap.val();
    if (!offer) {
      offer = await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => { unsub(); reject(new Error("Tempo esgotado aguardando o transmissor.")); }, 20000);
        const unsub = onValue(ref(db, `${base}/offer`), snap => {
          if (snap.exists()) { clearTimeout(timeout); unsub(); resolve(snap.val()); }
        });
      });
    }
    await viewerPeer.setRemoteDescription(new RTCSessionDescription(offer));
    offerInstalled = true;
    for (const candidate of pendingHostCandidates.splice(0)) {
      await viewerPeer.addIceCandidate(candidate).catch(() => {});
    }
    const answer = await viewerPeer.createAnswer();
    await viewerPeer.setLocalDescription(answer);
    await set(ref(db, `${base}/answer`), { type: answer.type, sdp: answer.sdp });
    listen(onValue(ref(db, `rooms/${roomId}/live`), snap => {
      if (snap.val() !== true) {
        message("O transmissor encerrou a live.", "");
        setStatus("Transmissão encerrada", "A live foi finalizada", false);
        video.srcObject = null;
        $("video-placeholder").hidden = false;
        cleanupViewer().catch(() => {});
      }
    }));
    setStatus(room.title || "Transmissão ao vivo", "Negociando conexão…", true);
    message("Solicitação enviada. Aguardando conexão de vídeo.", "success");
  } catch (err) {
    message(err.message || String(err), "error");
  } finally { $("join-btn").disabled = false; }
}

async function cleanupViewer() {
  clearListeners();
  if (viewerPeer) { viewerPeer.close(); viewerPeer = null; }
  if (roomId && viewerId) await remove(ref(db, `rooms/${roomId}/viewers/${viewerId}`)).catch(() => {});
  viewerId = null;
}
async function stopBroadcast() {
  $("stop-btn").disabled = true;
  clearListeners();
  for (const peer of viewerPeers.values()) peer.close();
  viewerPeers.clear();
  if (roomId && db) await update(ref(db, `rooms/${roomId}`), { live: false }).catch(() => {});
  if (localStream) localStream.getTracks().forEach(track => track.stop());
  localStream = null;
  video.srcObject = null;
  $("video-placeholder").hidden = false;
  $("live-badge").hidden = true;
  $("start-btn").disabled = false;
  $("copy-btn").disabled = true;
  $("share-link").value = "";
  $("viewer-count").textContent = "0 espectadores";
  setStatus("Nenhuma transmissão ativa", "Transmissão encerrada", false);
  message("Transmissão encerrada.", "");
  isBroadcaster = false; roomId = null;
}
window.addEventListener("beforeunload", () => {
  if (localStream) localStream.getTracks().forEach(t => t.stop());
  viewerPeers.forEach(p => p.close());
  if (viewerPeer) viewerPeer.close();
});
const initialRoom = new URL(location.href).searchParams.get("room");
if (initialRoom) {
  showTab("watch");
  $("room-input").value = initialRoom;
}
