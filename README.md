# LiveCam

Câmera ao vivo para até **5 pessoas**, com **senha**, sem gravação.

- **Transmissão:** o programa **LiveCam Transmissor** (pasta
  `transmissor-windows/`) captura a webcam e o microfone direto pelo Windows.
  Ele **não usa o navegador**, então **continua transmitindo com o computador
  bloqueado (Windows + L)** e impede o Windows de suspender ou reiniciar.
- **Para assistir:** só o navegador (Chrome, Edge, Safari, Firefox, inclusive
  no celular), pelo site `https://cyberbear-stack.github.io/livecam/`.
  O Chrome é usado **apenas para assistir**.

## 1. Site (GitHub Pages)

Envie para o repositório `livecam` os arquivos `index.html`, `viewer.html`,
`styles.css` e a pasta `js/` (com `crypto.js`, `signal.js` e `viewer.js`).

**Importante:** o site e o transmissor precisam ser da mesma versão. Ao
atualizar o transmissor, atualize também o site.

## 2. Instalar o transmissor no computador da câmera

1. Copie a pasta `transmissor-windows` para um lugar fixo do computador da
   câmera (exemplo: `C:\LiveCam`). Se já existia uma versão antiga ali,
   **substitua os arquivos** e mantenha o `config.json`: assim o link e a
   senha continuam os mesmos.
2. Dê dois cliques em **`INSTALAR.bat`**. Ele:
   - instala o Python, se precisar, e os componentes;
   - pede permissão de administrador (clique em **Sim**) para aplicar as
     proteções do Windows (veja abaixo);
   - cria o atalho **LiveCam Transmissor** na Área de Trabalho e faz o
     programa abrir sozinho sempre que o Windows iniciar;
   - abre a janela do transmissor.
3. Na janela:
   1. **Câmera:** escolha pelo nome (o mesmo que aparece no Windows). A
      imagem aparece à esquerda: confira se é a câmera certa.
   2. **Microfone:** escolha pelo nome. Fale algo: a barra de volume deve se
      mexer. Na dúvida, use **Microfone padrão do Windows**. O microfone de
      uma webcam costuma ter o nome dela (ex.: *Microfone (HD Webcam C270)*).
   3. **Qualidade:** 480p (leve) ou 720p.
   4. **Senha:** crie uma senha com pelo menos 8 caracteres.
   5. Clique em **Iniciar transmissão**. Quando aparecer **● NO AR**, clique
      em **Copiar** e envie o link e a senha para quem vai assistir.

Os botões **Câmeras**, **Som / microfones** e **Permissão da câmera** abrem
as Configurações do Windows, onde você vê os mesmos nomes e pode conferir se
o Windows deixa programas usarem a câmera e o microfone.

Pronto. Pode bloquear o computador com **Windows + L**. Não feche a janela
(minimizar pode). Se ela fechar por erro, abre de novo sozinha. Da próxima vez
que o Windows iniciar, a transmissão começa sozinha.

## O que o transmissor faz para não parar

| Problema | Como o programa evita |
|---|---|
| Tela bloqueada (Windows + L) | Roda fora do navegador e captura a câmera direto pelo Windows. O bloqueio não pausa o programa. |
| Computador suspender ou hibernar | Mantém um "pedido de energia" ativo enquanto está aberto. O instalador também desativa a suspensão na tomada. |
| Windows "economizar energia" com o programa | Desliga o modo de eficiência e roda com prioridade acima do normal. |
| Webcam USB desligada para economizar energia | O instalador desativa a suspensão seletiva de USB. |
| Internet desligar com a tela apagada | O instalador mantém a rede ligada em espera e a placa de rede sempre ligada. |
| Windows Update reiniciar o PC sozinho | O instalador configura o Windows Update para **baixar, mas só instalar quando você mandar**, e para nunca reiniciar com você logado. O programa também recusa pedidos de desligar/reiniciar enquanto está aberto. |
| Firewall bloquear o vídeo | O instalador libera o LiveCam no Firewall do Windows. |
| Câmera ou microfone travarem | Reabre sozinho em poucos segundos. Enquanto isso, quem assiste vê o aviso "Camera reconectando...". |
| Internet cair | Reconecta sozinho. |
| O programa fechar por erro | Abre de novo sozinho. |
| Fechar a tampa do notebook | Na tomada, fechar a tampa não faz nada. |

A imagem transmitida tem **data e hora gravadas** no canto, para quem assiste
saber que ela está ao vivo.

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

## Se não funcionar

- **A janela mostra "CONECTANDO AOS SERVIDORES…" e não passa para "NO AR":**
  o computador da câmera não alcança nenhum dos servidores de apresentação.
  Confira a internet; antivírus ou rede de empresa podem bloquear.
- **O navegador diz "O transmissor não respondeu":** confira se a janela do
  transmissor está aberta e mostra **● NO AR**, e se o site no GitHub foi
  atualizado junto com o transmissor.
- **"NO AR", mas quem assiste fica em "Conectando o vídeo…":** a rede de um
  dos lados bloqueia a conexão direta (comum em 4G e redes de empresa). Teste
  em outra rede (ex.: Wi-Fi de casa). Para esses casos dá para configurar um
  servidor TURN (veja abaixo).
- **Câmera "em uso por outro programa":** feche Zoom, Teams, Câmera do
  Windows ou abas do navegador que estejam usando a câmera.
- **Câmera ou microfone não aparecem:** clique em **Permissão da câmera** /
  **Permissão do microfone** e ligue "Permitir que aplicativos da área de
  trabalho acessem…".
- Tudo o que acontece fica registrado no arquivo `livecam.log`, na pasta do
  transmissor.

### Avançado: servidor TURN (opcional)

Feche o transmissor, abra o `config.json` no Bloco de Notas e acrescente
(com os dados do seu provedor de TURN):

```json
"turn": [{ "urls": "turn:servidor.exemplo.com:3478", "username": "usuario", "credential": "senha" }]
```

O transmissor envia esses dados para quem assiste automaticamente.

## Desinstalar

Dê dois cliques em **`DESINSTALAR.bat`**. Ele remove o início automático, os
atalhos, a regra do Firewall e as regras do Windows Update.

## Privacidade

- O vídeo vai **direto** do computador da câmera para cada espectador (WebRTC,
  criptografado). Não passa pelo GitHub nem por nenhum servidor, e nada é
  gravado.
- Servidores gratuitos (MQTT da EMQX, HiveMQ e Mosquitto, e o PeerJS) só
  fazem a "apresentação" inicial entre o transmissor e quem assiste. São usados
  todos ao mesmo tempo: basta um funcionar. As mensagens que passam por eles
  são **criptografadas com a senha** (AES-GCM), então esses servidores não
  conseguem ler nada nem se passar por quem assiste.
- A senha não é guardada em lugar nenhum: o transmissor guarda apenas uma
  chave derivada dela, e ela nunca é enviada pela rede.

## Internet

Cada espectador recebe sua própria cópia do vídeo. Em 480p, com 5 pessoas,
o computador da câmera precisa de cerca de 3 a 5 Mbps de upload; em 720p,
cerca de 8 Mbps.
