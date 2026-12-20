
# LiveCam

Transmissão de webcam e áudio via WebRTC.

## Características

- GitHub Pages
- WebRTC
- PeerJS para sinalização
- Webcam
- Microfone
- Até cinco espectadores
- Senha compartilhada
- Sem gravação
- Sem armazenamento de mídia

## Instalação

1. Envie todos os arquivos para a raiz do repositório livecam.
2. Acesse Settings no GitHub.
3. Abra Pages.
4. Selecione Deploy from a branch.
5. Escolha a branch main.
6. Selecione a pasta /(root).
7. Salve.

O endereço será:

https://SEU_USUARIO.github.io/livecam/

## Utilização

1. Abra o site.
2. Clique em Iniciar transmissão.
3. Informe uma senha com pelo menos oito caracteres.
4. Permita câmera e microfone.
5. Copie o link gerado.
6. Envie o link aos espectadores.
7. Compartilhe a senha.
8. Os espectadores abrem o link e digitam a senha.

## Privacidade

O projeto não possui funcionalidades de gravação ou
upload de mídia.

O áudio e vídeo são transportados via WebRTC.

A sinalização utiliza o serviço PeerJS.

## Limitações

O GitHub Pages não oferece autenticação de servidor.

A senha é validada pelo navegador transmissor e não
representa uma barreira de segurança de servidor.

A versão padrão utiliza infraestrutura pública de
sinalização e não configura servidor TURN próprio.

Para ambientes sensíveis, recomenda-se implementar
backend de autenticação e infraestrutura WebRTC própria.
