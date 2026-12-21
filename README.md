# Câmera ao vivo pelo GitHub Pages

Transmite o vídeo e o áudio da webcam de um computador Windows para até
**5 pessoas ao mesmo tempo**, por um link público protegido por **senha**.
Nada é gravado nem armazenado: o vídeo vai direto do seu computador para quem
está assistindo.

## Como funciona

```
 Seu PC (Chrome/Edge, página transmitir.html)
     │  vídeo + áudio direto, criptografado (WebRTC, ponto a ponto)
     ├──────────────► Espectador 1 (index.html)
     ├──────────────► Espectador 2
     └──────────────► ... até 5
```

- O **GitHub Pages** só entrega as páginas (HTML/JS). O vídeo não passa por ele.
- Um servidor público e gratuito de **sinalização** (PeerJS) apenas
  "apresenta" o espectador ao seu PC. Depois disso o vídeo segue direto entre
  os dois, com criptografia obrigatória (DTLS-SRTP).
- **A senha não fica no código.** O endereço secreto da transmissão é
  calculado a partir da senha (PBKDF2). Quem não sabe a senha não consegue
  calcular o endereço e, portanto, não encontra a câmera.

## Passo a passo

### 1. Publicar no GitHub Pages

1. Crie um repositório no GitHub (público: o GitHub Pages gratuito exige isso.
   Não há problema, porque não existe nenhum segredo nos arquivos).
2. Envie todos os arquivos desta pasta para o repositório.
3. Antes de publicar, abra `js/config.js` e troque `SALA` por um código só seu
   (ex.: `"camera-casa-7h2kq9"`).
4. No repositório: **Settings → Pages → Build and deployment → Source: Deploy
   from a branch → Branch: `main` / `(root)` → Save**.
5. Em 1 ou 2 minutos o site estará em
   `https://SEU-USUARIO.github.io/SEU-REPOSITORIO/`.

### 2. Preparar o computador com a webcam (uma vez só)

1. **Atalho do transmissor:** abra `windows/iniciar-transmissao.bat` no Bloco de
   Notas e troque a linha `set "URL=..."` pelo seu endereço, terminando em
   `/transmitir.html`. Salve o arquivo numa pasta fixa (ex.: `C:\Camera\`).
2. **Energia:** execute `windows/configurar-energia.bat` (botão direito →
   *Executar como administrador*). Isso impede o PC de entrar em suspensão. A
   tela pode apagar normalmente.
3. **Privacidade da câmera no Windows:** *Configurações → Privacidade e
   segurança → Câmera* (e *Microfone*): deixe ativado o acesso, inclusive
   **"Permitir que aplicativos da área de trabalho acessem a câmera"**.
4. **Placa de rede (recomendado):** *Gerenciador de Dispositivos → Adaptadores
   de rede →* sua placa *→ Propriedades → Gerenciamento de Energia →*
   desmarque *"Permitir que o computador desligue este dispositivo para
   economizar energia"*.
5. **Iniciar junto com o Windows:** pressione `Windows + R`, digite
   `shell:startup` e Enter. Na pasta que abrir, crie um atalho para o
   `iniciar-transmissao.bat`.

### 3. Primeira transmissão

1. Dê dois cliques em `iniciar-transmissao.bat`. Abre uma janela própria do
   Chrome (ou do Edge, se não houver Chrome).
2. Permita o acesso à câmera e ao microfone quando o navegador pedir.
3. Escolha a **senha**, a câmera, o microfone e a qualidade. Deixe marcado
   *"Lembrar neste computador e iniciar automaticamente"* e clique em
   **Iniciar transmissão**.
4. Pronto. Pode bloquear o PC com `Windows + L`. **Não feche** a janela do
   transmissor (pode minimizar).

Com a opção "lembrar" marcada, da próxima vez que o `.bat` abrir (inclusive na
inicialização do Windows) a transmissão começa sozinha, sem digitar nada.

### 4. Para assistir

Abra `https://SEU-USUARIO.github.io/SEU-REPOSITORIO/` em qualquer navegador
(computador ou celular), digite a senha e clique em **Assistir**. Se a conexão
cair, a página reconecta sozinha.

## Por que continua funcionando com a tela bloqueada

Bloquear o Windows (`Windows + L`) não desliga os programas. O risco é o
navegador "economizar energia" de uma página que considera invisível e atrasar
o que ela faz. O sistema se protege disso de três formas:

1. **O atalho `.bat`** abre o navegador com opções que desligam esse
   comportamento (`--disable-backgrounding-occluded-windows`,
   `--disable-background-timer-throttling`, `--disable-renderer-backgrounding`
   e desativação da detecção de janela oculta e do *throttling* intensivo). Ele
   usa um perfil separado, então as opções valem mesmo que você já tenha o
   Chrome aberto.
2. **Um "vigia" que roda num Web Worker** a cada 5 s mantém o registro no
   servidor de sinalização, reconecta se cair e remove espectadores que
   sumiram.
3. **Recuperação automática:** se a câmera ou o microfone pararem (driver
   reiniciado, cabo), a página tenta reabri-los e troca o vídeo para todos os
   espectadores sem derrubar ninguém. Se o servidor de sinalização cair, quem
   já está assistindo **continua assistindo**, e a página reconecta sozinha.

> **Teste uma vez antes de depender disso:** inicie a transmissão, bloqueie o
> PC com `Windows + L` e assista pelo celular **usando 4G (fora do Wi-Fi)** por
> 10 a 15 minutos.

O que **não** dá para contornar por software:

- **Suspensão/hibernação** desliga tudo. Por isso existe o `configurar-energia.bat`.
- **Reinicialização (ex.: Windows Update):** depois de reiniciar, o Windows
  fica na tela de login e nada roda até alguém entrar. Para voltar sozinho,
  configure o login automático (`Windows + R` → `netplwiz`) ou defina o
  horário ativo do Windows Update. Com o atalho em `shell:startup`, a
  transmissão recomeça assim que a sessão abre (e já pode bloquear de novo).

## Segurança e privacidade

- **Nada é armazenado** em lugar nenhum. Não há gravação nem servidor de vídeo.
- **Use uma senha razoável** (8 ou mais caracteres, não use `1234`). A senha
  vale também como "endereço": quanto mais difícil, mais difícil de adivinhar.
- A senha fica salva **apenas no navegador do computador transmissor**, se você
  marcar "lembrar". Para apagá-la, use o link *"Esquecer a senha salva neste
  computador"*.
- Para trocar a senha: clique em **Parar**, digite a nova e inicie de novo. Quem
  estava assistindo vai precisar da nova senha.
- Por ser ponto a ponto, o seu PC e os espectadores conseguem ver o endereço IP
  um do outro (é assim em qualquer chamada de vídeo WebRTC).

## Consumo de internet

Cada espectador recebe uma cópia do vídeo saindo do seu PC (até 1,5 Mbps cada,
ajustável em `BITRATE_MAX_VIDEO` no `js/config.js`). Com 5 pessoas, conte com
cerca de **8 Mbps de upload**. Se a sua internet tiver pouco upload, use a
qualidade 480p.

## Se alguém não conseguir assistir

- **"Senha incorreta ou câmera desligada":** confira a senha e se a janela do
  transmissor mostra **"No ar"**.
- **Fica em "Conectando" e não aparece vídeo** (comum em algumas redes 4G ou
  corporativas): a rede bloqueia conexão direta. A solução é um servidor
  **TURN**. Crie uma conta gratuita num provedor de TURN (ex.: Metered ou
  Cloudflare) e adicione o servidor em `ICE_SERVERS` no `js/config.js`:

  ```js
  { urls: "turn:ENDERECO:3478", username: "USUARIO", credential: "SENHA" },
  ```

  O vídeo continua criptografado de ponta a ponta mesmo passando por TURN.
  Observação: essa credencial fica visível no repositório público. Use uma
  conta gratuita com limite de uso.
- **"Limite de 5 espectadores atingido":** a página tenta de novo a cada 30 s.
  Quem fecha a aba libera a vaga em até 30 s.

## Servidor de sinalização próprio (opcional)

O servidor público do PeerJS é gratuito e não tem garantia de disponibilidade.
Se ele ficar instável, rode o seu próprio
([peerjs-server](https://github.com/peers/peerjs-server)) e configure
`SERVIDOR_PEERJS` no `js/config.js`.

## Arquivos

| Arquivo | Função |
|---|---|
| `index.html`, `js/assistir.js` | Página dos espectadores |
| `transmitir.html`, `js/transmitir.js` | Página do transmissor (só no PC da webcam) |
| `js/config.js` | Configurações (sala, limite, bitrate, servidores) |
| `js/common.js` | Cálculo do endereço a partir da senha e o relógio em Worker |
| `js/vendor/peerjs.min.js` | Biblioteca PeerJS 1.5.5 (licença MIT) |
| `windows/iniciar-transmissao.bat` | Abre o transmissor com as opções anti-suspensão |
| `windows/configurar-energia.bat` | Desativa suspensão/hibernação na tomada |
