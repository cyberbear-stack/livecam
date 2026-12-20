# Webcam Live — GitHub Pages + WebRTC

Aplicação estática para transmitir webcam **e microfone** em tempo real, sem gravação. O GitHub Pages hospeda a interface; Firebase Realtime Database é usado somente para sinalização WebRTC (ofertas, respostas e candidatos de conexão). O áudio/vídeo trafega por WebRTC entre transmissor e espectadores e **não é enviado ao Firebase nem salvo pela aplicação**.

## O que está incluído

- `index.html`: interface clara e responsiva.
- `style.css`: estilos.
- `app.js`: captura de câmera/microfone, sala pública, sinalização WebRTC e espectadores.
- `database.rules.json`: regras iniciais do Realtime Database.

**Sem gravação:** não há botão, rotina ou serviço de gravação. A aplicação não usa Firebase Storage nem salva arquivos de mídia. Os dados temporários de sinalização são metadados técnicos de conexão, não conteúdo de áudio/vídeo.

## 1. Criar e configurar o Firebase

1. Acesse https://console.firebase.google.com/ e crie um projeto.
2. Em **Authentication > Sign-in method**, habilite **Anonymous**.
3. Em **Realtime Database**, crie um banco de dados. Escolha a região mais próxima do público.
4. Em **Configurações do projeto > Geral > Seus apps**, crie um app Web e copie a configuração Firebase.
5. Abra `app.js` e substitua os valores do objeto `firebaseConfig`:
   - `apiKey`
   - `authDomain`
   - `databaseURL` (copie exatamente o endereço exibido no Firebase)
   - `projectId`
   - `appId`
6. Em **Realtime Database > Rules**, cole o conteúdo de `database.rules.json` e publique as regras.

As regras exigem autenticação anônima, mas permitem que qualquer visitante autenticado leia e escreva nos caminhos de salas. Isso é adequado apenas para um protótipo público: alguém que conheça a configuração do Firebase pode automatizar gravações ou interferir nas salas. Para uso público/produção, implemente limites de taxa, validação e autorização por sala em um backend confiável, além de monitoramento de custos.

## 2. Publicar no GitHub Pages

1. Crie um repositório no GitHub, por exemplo `webcam-live`.
2. Envie os quatro arquivos (`index.html`, `style.css`, `app.js`, `database.rules.json`) e este README para a raiz do repositório.
3. No GitHub, abra **Settings > Pages**.
4. Em **Build and deployment**, selecione **Deploy from a branch**.
5. Selecione a branch `main` e a pasta `/ (root)`, depois clique em **Save**.
6. Aguarde a publicação. O endereço será semelhante a `https://SEU-USUARIO.github.io/webcam-live/`.

Use o endereço HTTPS publicado. Navegadores normalmente só permitem câmera/microfone em HTTPS ou `localhost`.

## 3. Como usar

1. Abra o site publicado no navegador que terá a webcam.
2. Clique em **Transmitir > Iniciar webcam**.
3. Autorize câmera e microfone.
4. Copie o link público gerado e envie aos espectadores.
5. Os espectadores abrem o link, ou colam-no na aba **Assistir**.
6. Clique em **Encerrar** para finalizar.

A página aceita vários espectadores, criando uma conexão WebRTC individual para cada um. O computador transmissor precisa permanecer ligado, com a página aberta e a conexão ativa.

## Limitações importantes

- **NAT/firewall:** esta versão usa servidores STUN públicos. Algumas redes, operadoras e firewalls exigem um servidor TURN para retransmitir mídia. Se a conexão falhar em redes diferentes, configure um serviço TURN e adicione suas credenciais em `rtcConfig.iceServers` no `app.js`. Não coloque credenciais TURN permanentes em repositório público; obtenha credenciais temporárias de um backend.
- **Escalabilidade:** cada espectador recebe um fluxo WebRTC separado do transmissor. A banda de upload do transmissor cresce com o número de espectadores. Para audiências maiores, use um SFU (por exemplo, LiveKit, mediasoup ou Janus) em vez de conexões P2P em malha.
- **Segurança:** o link funciona como um identificador de sala, não como controle de acesso forte. Qualquer pessoa com o link pode assistir enquanto a sala estiver ativa. A configuração pública de Firebase é identificadora do projeto, não uma senha. Não envie dados sensíveis pelo canal de sinalização.
- **HTTPS:** câmera e microfone exigem contexto seguro. GitHub Pages fornece HTTPS.
- **Áudio:** alguns navegadores bloqueiam reprodução automática com som. O espectador pode precisar tocar no vídeo para liberar o áudio.

## Teste local

Não abra `index.html` diretamente pelo sistema de arquivos. Rode um servidor local, por exemplo:

```bash
python -m http.server 8000
```

Acesse `http://localhost:8000`. O localhost é tratado como contexto seguro pelos navegadores modernos.

## Solução de problemas

- **“Configure as credenciais…”**: confira `firebaseConfig` em `app.js`.
- **auth/operation-not-allowed**: habilite o provedor Anonymous no Firebase Authentication.
- **Permission denied**: publique as regras e confirme que o Realtime Database está habilitado.
- **Câmera indisponível**: use HTTPS/localhost e permita o acesso no navegador.
- **A sala não existe/foi encerrada**: gere um novo link iniciando outra transmissão.
- **Fica aguardando ou não conecta**: teste em outra rede; se necessário, adicione TURN.

## Aviso de privacidade

A captura só começa após o clique em “Iniciar webcam” e a permissão do navegador. O transmissor deve informar os participantes e obter autorização antes de compartilhar áudio/vídeo. Encerre a transmissão quando terminar.
