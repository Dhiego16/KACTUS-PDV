# Supabase do PDV Kactu's — migrations

Backend único de produção desde a virada de 30/12/2026 (~10:15).
O rollback/reserva do Firestore foi **fechado por decisão do dono em
30/12/2026**: não voltar as flags para `firestore`. Backup final do
Firestore: `kactus-pdv-firestore-backup-final-2026-12-30-17h36.zip`
no Drive da conta da loja (diegordiasdrd@gmail.com), com contagens
conferidas (users 3, customers 6.814, products 47, orders 4.374,
sales 4, subscriptions 87, notifications 8, compatibilities 1).
O Firebase do PDV (projeto `kactus-pdv`) é separado do Firebase do
Cadê Meu Baú — não mexer no do app.

Projeto Supabase: `kactus-pdv`, região `sa-east-1` (São Paulo).

## Migrations (ordem de aplicação)

1. `migrations/20261230000001_schema_completo.sql` — schema completo:
   tabelas `public` + `private` (credenciais, refresh tokens, rate
   limit, auditoria), RLS/policies espelhando as regras antigas com
   reforços (papel conferido contra a linha atual + `token_version`,
   trava de época `data_epoch`, imutáveis, teto de 4 fotos/OS),
   Realtime e todas as RPCs (reserva de número, estoque, fila
   WhatsApp, `apply_diff`, auth `auth_*`, consulta pública de OS só
   via `service_role`, `reset_shop_data`).
2. `migrations/20261230000002_device_sales.sql` — venda de aparelhos
   (`device_sales`, IMEI único, só admin/caixa escreve, contador e
   RPC próprios, `apply_diff`/`reset_shop_data` atualizados).
3. `migrations/20261230000003_trava_tabelas_backup.sql` — trava
   (revoke + RLS) das três tabelas `backup_20261230_*` criadas fora
   de migration durante a limpeza de dados. Ver o cabeçalho do
   arquivo; nenhum dado apagado, destino final é decisão do dono.
4. `migrations/20261230000004_auditoria_app.sql` — auditoria app/API
   (30/12/2026): `credentials.must_change_pin` (troca obrigatória de
   senha fraca, limpa no `auth_set_pin`, devolvida no login/refresh)
   e `public_order_status` escolhendo a OS do cliente cujo telefone
   confere entre duplicadas (mais recente).

As migrations são idempotentes o bastante para re-rodar
(`create if not exists` / `drop policy if exists` /
`create or replace` / seeds `on conflict do nothing`), mas a ordem
importa: 001 → 002 → 003 → 004, como `postgres` (SQL Editor ou pooler).
Mudança nova = arquivo novo com timestamp maior, nunca editar uma
migration já aplicada em produção sem registrar a divergência aqui.

## Conferência repo × banco (30/12/2026)

Versionado a partir do estado real, não só dos arquivos de trabalho:
dump de `pg_tables`/`information_schema.columns`, constraints,
índices, `pg_policies`, triggers, publicação do Realtime, grants e
`pg_get_functiondef` de todas as funções `public`/`private`,
comparado com 001+002.

- Corpo de todas as RPCs idêntico ao banco, incluindo
  `reset_shop_data` (só admin, confirmação textual, época nova,
  apaga dados da loja e preserva usuários/settings/compatibilidades).
- 58 policies, todas `authenticated` com `is_staff()` /
  `is_admin()` / `is_admin_or_caixa()`; nenhuma policy para `anon`.
- Divergência encontrada e corrigida no arquivo da 001: faltava
  `private.claim_app_user_id()` (a primeira definição vinha com o
  nome duplicado de `current_app_user_id`); em produção a função
  existe. Sem a correção, a 001 não reproduzia o banco.
- Divergência encontrada e corrigida no banco (migration 003): as
  tabelas `backup_20261230_*` estavam em `public` sem RLS e com
  grant total para `anon`/`authenticated` (default privileges).
  Trancadas em 30/12/2026, dados preservados.
- Extensões em uso: `pg_trgm` (busca de cliente). As demais do
  projeto (`pgcrypto`, `uuid-ossp`, `pg_stat_statements`,
  `supabase_vault`) são padrão do Supabase, não do PDV.

## Regra para tabela/função nova

Os default privileges do Supabase dão grant total a `anon` e
`authenticated` em tabela nova de `public` e `execute` a todos em
função nova. Toda migration que cria tabela/função precisa, no
mesmo arquivo:

- tabela: `enable row level security`, `revoke all ... from public,
  anon, authenticated`, grants mínimos e policies por papel;
- função: `revoke all ... from public, anon` e `grant execute` só
  para quem deve chamar (`authenticated` ou só `service_role` nas
  RPCs de servidor, como as `auth_*` e a consulta pública);
- conferir depois no banco: nenhuma tabela `public` sem RLS,
  nenhum grant para `anon`/`PUBLIC`.
