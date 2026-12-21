# LiveCam

Câmera ao vivo para até **5 pessoas**, com **senha**, sem gravação.

- **Transmissão:** um programa no Windows (`transmissor-windows/`) captura a
  webcam e o microfone. Ele roda fora do navegador, então **continua
  transmitindo com o computador bloqueado (Windows + L)**.
- **Para assistir:** basta o navegador (Chrome, Edge, Safari, Firefox,
  inclusive no celular), pelo site publicado no GitHub Pages.

## 1. Publicar o site (uma vez só)

1. Crie um repositório público chamado `livecam` no GitHub.
2. Envie todos os arquivos desta pasta para a raiz do repositório.
3. No repositório: **Settings → Pages → Deploy from a branch →
   main / (root) → Save**.
4. Em 1 ou 2 minutos o site estará em `https://SEU_USUARIO.github.io/livecam/`.

## 2. Instalar o transmissor no computador da câmera (uma vez só)

1. Copie a pasta `transmissor-windows` para o computador da câmera, num lugar
   fixo (exemplo: `C:\LiveCam`).
2. Dê dois cliques em **`INSTALAR.bat`**. Ele:
   - instala o Python, se precisar, e os componentes;
   - pergunta o endereço do site, a **senha**, a câmera, o microfone e a
     qualidade;
   - pede permissão de administrador (clique em **Sim**) para aplicar as
     proteções do Windows (veja abaixo);
   - cria o atalho **LiveCam Transmissor** na Área de Trabalho e faz o
     programa abrir sozinho sempre que o Windows iniciar.
3. A janela do transmissor abre e mostra o **link para os espectadores**.
   Envie o link e a senha para quem vai assistir.

Pronto. Pode bloquear o computador com **Windows + L**. Só não feche a janela
do transmissor (minimizar pode).

## O que o transmissor faz para não parar

| Problema | Como o programa evita |
|---|---|
| Tela bloqueada (Windows + L) | Roda fora do navegador e captura a câmera direto pelo Windows. O bloqueio não pausa o programa. |
| Computador suspender ou hibernar | Avisa o Windows de que está trabalhando. O instalador também desativa a suspensão na tomada. |
| Windows "economizar energia" com o programa | Desliga o modo de eficiência e roda com prioridade acima do normal. |
| Windows Update reiniciar o PC sozinho | O instalador configura o Windows Update para **baixar as atualizações, mas só instalar quando você mandar**, e para nunca reiniciar com você logado. O programa também recusa pedidos de desligar/reiniciar enquanto está aberto. |
| Câmera ou microfone travarem | Reabre sozinho em poucos segundos, sem derrubar quem está assistindo. |
| Internet cair | Reconecta sozinho. Quem já está assistindo continua vendo enquanto a conexão direta funcionar. |
| O programa fechar por erro | Reinicia sozinho em 5 segundos. |
| Fechar a tampa do notebook | Na tomada, fechar a tampa não faz nada. |

### Atualizações do Windows

Como as atualizações não são mais instaladas sozinhas, instale-as de vez em
quando, num momento em que a câmera possa ficar fora do ar: **Configurações →
Windows Update → Instalar**. Depois de reiniciar, faça login. O transmissor
abre sozinho, e você pode bloquear a tela de novo.

> No Windows **Home**, o próprio Windows pode ignorar parte dessas regras do
> Windows Update. Se o PC reiniciar mesmo assim, use **Configurações →
> Windows Update → Pausar atualizações** (até 5 semanas).

## Como assistir

Abra o link exibido no transmissor (ele termina em `viewer.html?room=...`),
digite a senha e clique em **Conectar**. Se a conexão cair, a página reconecta
sozinha.

## Mudar a senha, a câmera ou a qualidade

Na pasta `transmissor-windows`, dê dois cliques em **`CONFIGURAR.bat`**.
Depois feche a janela do transmissor e abra de novo pelo atalho **LiveCam
Transmissor**. O link continua o mesmo.

## Desinstalar

Dê dois cliques em **`DESINSTALAR.bat`**. Ele remove o início automático, os
atalhos e as regras do Windows Update.

## Privacidade

- O vídeo vai **direto** do computador da câmera para cada espectador (WebRTC,
  criptografado). Não passa pelo GitHub nem por nenhum servidor, e nada é
  gravado.
- Um servidor gratuito (PeerJS) só faz a "apresentação" inicial entre o
  transmissor e quem assiste.
- A senha não é guardada em lugar nenhum: o transmissor guarda apenas uma
  chave derivada dela. Ela também nunca é enviada pela rede: o espectador
  prova que a conhece respondendo a um desafio criptográfico.

## Internet

Cada espectador recebe sua própria cópia do vídeo. Em 480p, com 5 pessoas,
o computador da câmera precisa de cerca de 3 a 5 Mbps de upload; em 720p,
cerca de 8 Mbps.
