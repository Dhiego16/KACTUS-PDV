# PDV em produção: Cloudflare + Supabase

Endereço de produção: https://kactus-pdv.cj22233333.workers.dev

- Cloudflare Workers Assets serve `dist/`; o Worker `cloudflare/worker.js`
  aplica os cabeçalhos de segurança e repassa `/api/*`.
- A API pesada roda na Edge Function `pdv-api` do Supabase real
  (`supabase/functions/pdv-api/index.ts`, empacotada com esbuild
  `--platform=node --format=esm`).
- Build da tela: `VITE_SUPABASE_URL` e `VITE_SUPABASE_ANON_KEY` do projeto
  real; nunca `VITE_PDV_TESTE` em produção. A chave pública vai INTEIRA
  (publishable de 46 caracteres, via API de gestão do Supabase, gravada em
  `.env.production.local`, fora do git): em 01/01/2027 um build subiu só com
  o prefixo `sb_publishable_` e a sincronização quebrou com "Invalid API
  key". O `deploy-cloudflare.py` agora barra bundle com chave truncada.
- Publicar tela/Worker: `python3 scripts/deploy-cloudflare.py`
  (usa a conexão Cloudflare já autorizada; nenhum segredo no repo).
- Secrets da Edge Function (só nomes): `PDV_JWT_SECRET`,
  `NFSE_CERT_ENCRYPTION_KEY`, `WHATSAPP_OFFICIAL_ENCRYPTION_KEY`,
  `NFSE_ALLOW_PRODUCTION`, `PASSKEY_EXTRA_RP_IDS` e, quando cadastrada,
  `GEMINI_API_KEY`. Valores nunca vão para o repo/chat.
- Face ID é por domínio: chave cadastrada na Vercel não vale no endereço
  Cloudflare. O Dono precisa cadastrar a chave do endereço novo antes de
  a Vercel ser excluída, senão aparelho novo fica sem caminho de entrada.
- Trocar `NFSE_CERT_ENCRYPTION_KEY` exige reinstalar o certificado A1 pela
  tela segura do Dono; o certificado antigo guardado não descriptografa
  com a chave nova.
