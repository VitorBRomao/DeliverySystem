# Rota Certa — Gestão de entregas

Aplicação web em português para registrar pedidos, entregas, turnos e lançamentos financeiros. O frontend usa React, Vite e TypeScript; o backend compartilhado é Supabase. O OCR de pedidos e comprovantes roda no navegador com Tesseract.js.

## Desenvolvimento local

1. Instale Node.js 22.12 ou superior.
2. Instale as dependências com `npm install`.
3. Copie `.env.example` para `.env.local` e preencha a URL e a chave anon do seu projeto Supabase.
4. Execute `npm run dev`.

`npm test` executa os testes das regras financeiras; `npm run typecheck` verifica os tipos; `npm run build` cria o site estático em `dist`.

## Configurar Supabase

1. Crie um projeto Supabase e instale a Supabase CLI.
2. Vincule o projeto e aplique o esquema:

   ```powershell
   supabase login
   supabase link --project-ref SEU_PROJECT_REF
   supabase db push
   ```

3. Implante a função de cadastro:

   ```powershell
   supabase functions deploy register-driver
   ```

   O runtime fornece as chaves privilegiadas à função. Não copie chaves secretas para o código, `.env.local`, GitHub Actions ou frontend. A função converte nome+PIN em uma credencial Supabase Auth interna; o PIN deve ter de 6 a 12 dígitos. O limite de cadastro é de cinco tentativas por IP por hora. A autenticação Supabase também aplica seus próprios limites de login.

4. Configure `VITE_SUPABASE_URL` e a chave publicável `VITE_SUPABASE_PUBLISHABLE_KEY` no `.env.local` para desenvolvimento. No GitHub, adicione esses valores como Actions secrets com os nomes `VITE_SUPABASE_URL` e `VITE_SUPABASE_PUBLISHABLE_KEY`. A chave publicável pode aparecer no navegador; nunca use uma chave `sb_secret_` no frontend.

## GitHub Pages

- O workflow `.github/workflows/deploy.yml` compila o frontend e publica `dist` no GitHub Pages quando há push para `main` ou disparo manual.
- Em **Settings → Pages**, selecione **GitHub Actions** como origem de publicação.
- O workflow configura automaticamente a base do site para repositórios de projeto e para repositórios `*.github.io`.
- A URL raiz abre a página inicial. Os atalhos usam `?modo=entregador` e `?modo=chefe`.

## Acesso e privacidade — leia antes de publicar

O modo Chefe foi solicitado sem login. Assim, as políticas do Supabase permitem leitura anônima dos nomes de entregadores, endereços, telefones, pedidos, lançamentos e imagens de comprovantes; também permitem que visitantes anônimos registrem Notas de Pagamento para qualquer entregador. **O link não é uma barreira de segurança.** O bucket de comprovantes é público e os endpoints podem ser acessados sem abrir a interface. Qualquer pessoa com acesso aos dados/chaves públicas poderá visualizar os dados e efetuar os lançamentos permitidos. Não publique informações de terceiros sem autorização e não use esse modo em produção se essa exposição não for aceitável.

O modo Entregador usa nome e PIN como credencial de acesso. Como o cadastro não pede e-mail, não existe recuperação automática de PIN; o usuário deve guardar o PIN. Um PIN numérico curto não equivale a uma senha forte.

O OCR exige conexão para carregar o mecanismo/modelo em português na primeira utilização, mas a imagem é processada no navegador e não é enviada ao serviço de OCR. O OCR não autentica comprovantes bancários; confira a imagem e os dados antes de confirmar o lançamento.

## Observações operacionais

- As tarifas iniciais ficam nas tabelas `delivery_pricing` e `delivery_settings`, criadas pela migração. A interface lê esses valores; a tarifa e o adicional vigentes ficam registrados em cada entrega, preservando o valor histórico mesmo se a configuração mudar.
- Uma entrega confirmada cria automaticamente lançamentos separados de frete e adicional. Para alterar as taxas, atualize essas tabelas pelo SQL Editor do Supabase.
- A imagem da nota de pedido é usada para o OCR local e não é armazenada; os dados revisados ficam no histórico. Imagens de comprovantes bancários são mantidas no bucket público `payment-proofs`.
- Um turno cria seu lançamento de diária; a diária é R$ 10/h e o turno padrão é 17h–0h.
- Pagamentos do cliente são informativos e não diminuem o saldo devido pelo chefe.
- Notas de Pagamento confirmadas diminuem imediatamente o saldo. O comprovante original fica associado ao histórico.
- Estornos de pagamentos são lançamentos positivos vinculados à Nota original e validados para não permitir duplicidade. Como o modo Chefe é público, qualquer pessoa com o link também poderá estornar pagamentos.
