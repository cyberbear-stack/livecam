# LiveCam

Transmissão de webcam e áudio ao vivo pelo navegador, hospedada no GitHub Pages.
Não precisa instalar nada: basta abrir o site, permitir a câmera e transmitir.

## Funcionalidades

- Funciona só no navegador (Chrome, Edge, Firefox, Safari)
- Webcam e áudio ao vivo
- Até 5 espectadores ao mesmo tempo
- Acesso por senha
- Botão para silenciar o microfone
- Relógio sobre a imagem
- Continua transmitindo com o computador bloqueado (Windows + L)
- Reconexão automática
- Sem gravação e sem armazenamento de vídeo ou áudio

## Instalação (uma vez só)

1. Crie um repositório público chamado `livecam` no GitHub.
2. Envie todos os arquivos desta pasta para a raiz do repositório.
3. No repositório, abra **Settings → Pages**.
4. Em **Source**, escolha **Deploy from a branch**.
5. Selecione a branch **main** e a pasta **/(root)**.
6. Clique em **Save**.

Em 1 ou 2 minutos o site estará em:

```
https://SEU_USUARIO.github.io/livecam/
```

## Como transmitir

1. No computador com a webcam, abra o site e clique em **Iniciar transmissão**.
2. Crie uma senha (mínimo 8 caracteres).
3. Clique em **Iniciar transmissão** e permita o acesso à câmera e ao microfone.
4. Copie o link gerado e envie para os espectadores, junto com a senha.
5. Deixe a aba aberta. Você pode bloquear o computador com **Windows + L**.

O link é sempre o mesmo naquele navegador: se a aba for fechada e você iniciar
de novo, os espectadores usam o mesmo link e se reconectam sozinhos.

## Como assistir

Abra o link recebido, digite a senha e clique em **Conectar**.

## Para não parar de transmitir

- **Não feche a aba** do transmissor (minimizar pode).
- O computador **não pode entrar em suspensão**: em *Configurações do Windows →
  Sistema → Energia*, deixe **"Suspender" como "Nunca"** quando ligado na
  tomada. Bloquear a tela pode; suspender, não.
- Teste uma vez: inicie, bloqueie com Windows + L e assista pelo celular no 4G
  por alguns minutos.

## Privacidade

- O vídeo vai **direto** do seu computador para cada espectador (WebRTC,
  criptografado). Ele não passa pelo GitHub nem por nenhum servidor e não é
  gravado em lugar nenhum.
- Um servidor gratuito do PeerJS só faz a "apresentação" inicial entre os
  navegadores.
- A senha nunca é enviada pela rede: o espectador prova que a conhece
  respondendo a um desafio criptográfico.

## Internet

Cada espectador recebe sua própria cópia do vídeo. Com 5 pessoas assistindo,
o computador que transmite precisa de cerca de 8 Mbps de upload.

## Relógio

O relógio aparece sobre o vídeo e mostra o horário do aparelho em que está sendo
exibido.
