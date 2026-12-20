
# LiveCam

Sistema de transmissão de webcam e áudio via WebRTC.

## Funcionalidades

- GitHub Pages
- Webcam ao vivo
- Áudio em tempo real
- Controle de microfone
- Relógio na imagem
- Até cinco espectadores
- Senha de acesso
- Sem gravação de vídeo
- Sem gravação de áudio
- Sem armazenamento de mídia

## Instalação

1. Envie todos os arquivos para a raiz do repositório livecam.
2. Acesse Settings no GitHub.
3. Entre em Pages.
4. Selecione Deploy from a branch.
5. Escolha a branch main.
6. Selecione /(root).
7. Clique em Save.

Endereço:

https://SEU_USUARIO.github.io/livecam/

## Como transmitir

1. Abra o site.
2. Clique em Iniciar transmissão.
3. Informe uma senha.
4. Permita acesso à câmera e ao microfone.
5. Copie o link gerado.
6. Compartilhe o link e a senha.

## Controle de microfone

O botão Silenciar microfone desativa a trilha
de áudio sem interromper o vídeo.

O botão Ativar microfone reativa o áudio.

## Relógio

O relógio é atualizado a cada segundo
e aparece sobre o vídeo.

O horário é local do dispositivo que
está exibindo a transmissão.

## Privacidade

O projeto não implementa gravação ou upload
de áudio e vídeo.

O transporte de mídia utiliza WebRTC.

O PeerJS é utilizado como serviço de sinalização.

## Limitações de segurança

GitHub Pages não oferece autenticação de servidor.

A senha é validada pelo navegador transmissor.
Isso não substitui autenticação robusta no servidor.

O projeto utiliza infraestrutura pública de sinalização
e não configura servidor TURN próprio.

Para uso sensível, implemente backend próprio,
autenticação de servidor e infraestrutura WebRTC adequada.
