// Configurações do sistema. Edite à vontade.
window.CAM_CONFIG = {
  // Identificador da sua câmera. Troque por uma frase/código só seu
  // (ex.: "camera-sala-8f3k2") antes de publicar. Ele entra no cálculo
  // do endereço secreto da transmissão, junto com a senha.
  SALA: "cam",

  // Máximo de espectadores simultâneos.
  MAX_ESPECTADORES: 5,

  // Limite de bitrate do vídeo por espectador (bits/s).
  // 5 espectadores x 1,5 Mbps = ~7,5 Mbps de upload no seu PC.
  BITRATE_MAX_VIDEO: 1500000,

  // Servidor de sinalização (só "apresenta" as duas pontas; o vídeo
  // não passa por ele). null = servidor público gratuito do PeerJS.
  SERVIDOR_PEERJS: null,
  // Exemplo de servidor próprio:
  // SERVIDOR_PEERJS: { host: "meu-servidor.com", port: 443, path: "/", secure: true },

  // Servidores STUN/TURN. STUN resolve a maioria das redes domésticas.
  // Se alguém não conseguir assistir (ex.: em 4G ou rede corporativa),
  // adicione um servidor TURN aqui (ver README).
  ICE_SERVERS: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    { urls: "stun:stun.cloudflare.com:3478" },
  ],
};
