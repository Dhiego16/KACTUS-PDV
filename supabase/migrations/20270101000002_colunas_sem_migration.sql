-- Colunas que o cliente já envia mas que só existiam no banco real
-- (criadas direto em produção, sem migration): num banco novo montado
-- pelas migrations (cópia de teste da hospedagem, 01/01/2027) o
-- apply_diff recusava a escrita com "coluna desconhecida" e a fila
-- travava — importação UniTV não subia, aviso do assinante caía em
-- FK 23503 (assinatura inexistente na nuvem) e a venda da renovação
-- ficava atrás na fila. Idempotente: em produção é no-op.

alter table public.subscriptions
  add column if not exists last_renewal_source text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'subscriptions_last_renewal_source_check'
       and conrelid = 'public.subscriptions'::regclass
  ) then
    alter table public.subscriptions
      add constraint subscriptions_last_renewal_source_check
      check (last_renewal_source = any (array['pdv'::text, 'painel'::text]));
  end if;
end $$;

alter table public.device_sales
  add column if not exists legacy_id text,
  add column if not exists review_note text;

create unique index if not exists device_sales_legacy_id_uidx
  on public.device_sales (legacy_id)
  where legacy_id is not null and legacy_id <> '';
