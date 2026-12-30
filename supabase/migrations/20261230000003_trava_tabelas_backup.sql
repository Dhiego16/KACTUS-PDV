-- =====================================================================
-- PDV Kactu's — migração 003: trava das tabelas de backup de 30/12/2026
--
-- Achado da auditoria banco/regras (30/12/2026), conferido no banco
-- real: as três tabelas abaixo foram criadas em `public` durante a
-- limpeza/filtro de dados, FORA das migrations 001/002, e herdaram os
-- default privileges do Supabase: RLS desligado e grant total
-- (select/insert/update/delete/truncate/...) para `anon` e
-- `authenticated`. Como `public` é exposto no PostgREST e a anon key
-- é pública no front, os dados estavam legíveis/graváveis sem login:
--   backup_20261230_customers_fora_filtro  (5.029 linhas)
--   backup_20261230_orders_pre2026         (2.175 linhas)
--   backup_20261230_products_legados       (46 linhas)
--
-- Correção aplicada em produção em 30/12/2026 e versionada aqui:
-- revoke de public/anon/authenticated + RLS ligado sem policy
-- (só postgres/service_role alcançam). NENHUM dado foi apagado.
-- Idempotente e tolerante a tabela ausente (banco novo, sem os
-- backups, roda sem erro).
--
-- Pendência de decisão do dono: manter essas tabelas trancadas como
-- arquivo morto, mover para o schema `private` ou apagar depois de
-- exportar. Enquanto isso, ficam trancadas.
--
-- LIÇÃO para toda migration futura: tabela nova em `public` nasce com
-- grant total para anon/authenticated (default privileges). Toda
-- tabela nova precisa, na mesma migration: enable row level security
-- + revoke all from public, anon, authenticated + grants/policies
-- mínimos. Ver supabase/README.md.
-- =====================================================================

do $$
declare
  t text;
begin
  foreach t in array array[
    'backup_20261230_customers_fora_filtro',
    'backup_20261230_orders_pre2026',
    'backup_20261230_products_legados'
  ] loop
    if to_regclass(format('public.%I', t)) is not null then
      execute format(
        'revoke all on public.%I from public, anon, authenticated', t);
      execute format(
        'alter table public.%I enable row level security', t);
    end if;
  end loop;
end $$;
