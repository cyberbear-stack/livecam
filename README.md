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
- Reativa a câmera e reconecta sozinho
- Registro de eventos para diagnóstico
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

## Para não parar de transmitir (Windows + L)

A página tem várias proteções automáticas contra o bloqueio de tela:

- **Mantém a aba ativa:** toca um som contínuo, baixo demais para ser ouvido,
  e segura uma "trava" do navegador. Assim o Chrome/Edge não pausa nem congela
  a aba, e o Windows não entra em suspensão enquanto ela toca.
- **Reativa a câmera e o microfone sozinha:** se o Windows tomar ou desligar a
  câmera durante o bloqueio, ou se a imagem parar de sair por 12 segundos, a
  câmera é reaberta e trocada para todos os espectadores, sem derrubar
  ninguém.
- **Reconecta ao servidor** e remove espectadores que sumiram, mesmo com a
  tela bloqueada.
- **Do lado de quem assiste:** se a imagem congelar, a página avisa e
  reconecta sozinha.

### Proteção máxima (recomendado)

No painel do transmissor, clique em **Baixar atalho para Windows** (uma vez
só) e passe a abrir a transmissão sempre por esse atalho, com dois cliques. Ele
abre o Chrome/Edge numa janela própria configurada para nunca pausar a página
quando o computador é bloqueado. Se o navegador perguntar, escolha **Manter**
o arquivo. Na primeira vez, permita a câmera de novo nessa janela. O link dos
espectadores continua o mesmo.

### Se ainda assim parar

1. Desbloqueie o computador e abra **Registro de eventos**, no fim do painel
   do transmissor. Ele mostra o que aconteceu e em que horário, por exemplo
   *"A página ficou 300 s parada"* ou *"Câmera foi desligada pelo sistema"*.
   Use **Copiar registro** para enviar a quem for ajudar.
2. Se o registro mostrar a página parada por muito tempo, o Windows suspendeu
   o computador. Em *Configurações → Sistema → Energia*, deixe **Suspender**
   como **Nunca** na tomada.
3. Se o notebook tiver **reconhecimento facial (Windows Hello)** usando a mesma
   webcam, a tela de bloqueio pode tomar a câmera por alguns segundos. A página
   reativa a câmera sozinha; para evitar até essa pausa, desative o
   reconhecimento facial em *Configurações → Contas → Opções de entrada*.

Não feche a aba do transmissor (minimizar pode).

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
