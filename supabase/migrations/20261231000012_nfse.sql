-- NFS-e padrão nacional (31/12/2026).
--
-- Configuração fiscal (sem segredo) em settings.fiscal_config.
-- Certificado A1/senha NUNCA no banco: só variáveis sensíveis do
-- servidor (Vercel). Notas em tabela própria, sem grant para a
-- equipe: só a função do servidor (service_role) lê/escreve, depois
-- de conferir sessão e papel. XML autorizado guardado para download
-- e DANFSe; DPS assinada guardada para auditoria/idempotência.

alter table public.settings
  add column if not exists fiscal_config jsonb;

create table if not exists public.nfse_invoices (
  id              text primary key,
  order_id        text not null references public.orders (id) on delete restrict,
  environment     text not null check (environment in ('homologacao', 'producao')),
  status          text not null default 'rascunho'
                  check (status in ('rascunho', 'enviando', 'autorizada', 'rejeitada', 'cancelada')),
  idempotency_key text not null unique,
  taker_name      text not null default '',
  taker_doc       text not null default '',
  description     text not null default '',
  service_amount  numeric(12,2) not null default 0 check (service_amount >= 0),
  parts_amount    numeric(12,2) not null default 0 check (parts_amount >= 0),
  discount        numeric(12,2) not null default 0 check (discount >= 0),
  dps_series      int,
  dps_number      bigint,
  dps_id          text not null default '',
  access_key      text not null default '',
  nfse_number     text not null default '',
  dps_xml         text not null default '',
  nfse_xml        text not null default '',
  event_xml       text not null default '',
  rejection       text not null default '',
  cancel_reason   text not null default '',
  created_by      text not null default '',
  authorized_at   timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

-- Uma nota viva por OS+ambiente: clique duplo/retry não emite duas.
create unique index if not exists nfse_invoices_order_env_live_uidx
  on public.nfse_invoices (order_id, environment)
  where status in ('rascunho', 'enviando', 'autorizada');
create index if not exists nfse_invoices_order_idx
  on public.nfse_invoices (order_id, created_at desc);
create unique index if not exists nfse_invoices_dps_uidx
  on public.nfse_invoices (environment, dps_series, dps_number)
  where dps_number is not null;

alter table public.nfse_invoices enable row level security;
revoke all on public.nfse_invoices from public, anon, authenticated;
grant all on public.nfse_invoices to service_role;

-- Sequência da DPS por ambiente+série. O número é reservado e
-- gravado ANTES do envio (commit antes do POST): timeout nunca gera
-- número novo, a mesma DPS é consultada/reusada.
create table if not exists public.nfse_sequences (
  environment text not null,
  series      int not null,
  next_number bigint not null default 1 check (next_number >= 1),
  primary key (environment, series)
);
alter table public.nfse_sequences enable row level security;
revoke all on public.nfse_sequences from public, anon, authenticated;
grant all on public.nfse_sequences to service_role;

-- Começa o envio de uma nota: trava a linha, reusa número já
-- reservado (retry da mesma DPS) ou reserva o próximo da sequência
-- (respeitando o primeiro número configurado pelo Dono).
create or replace function public.nfse_begin_send(
  p_invoice_id text,
  p_first_number bigint
) returns public.nfse_invoices
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.nfse_invoices;
  v_next bigint;
begin
  select * into v from public.nfse_invoices where id = p_invoice_id for update;
  if not found then
    raise exception 'nfse_not_found';
  end if;
  if v.status in ('autorizada', 'cancelada') then
    return v;
  end if;
  if v.dps_number is null then
    insert into public.nfse_sequences (environment, series, next_number)
    values (v.environment, v.dps_series, greatest(p_first_number, 1))
    on conflict (environment, series) do nothing;
    update public.nfse_sequences
       set next_number = greatest(next_number, greatest(p_first_number, 1)) + 1
     where environment = v.environment and series = v.dps_series
     returning next_number - 1 into v_next;
    update public.nfse_invoices
       set dps_number = v_next, status = 'enviando', updated_at = now()
     where id = v.id
     returning * into v;
  else
    update public.nfse_invoices
       set status = 'enviando', updated_at = now()
     where id = v.id
     returning * into v;
  end if;
  return v;
end;
$$;
revoke all on function public.nfse_begin_send(text, bigint) from public, anon, authenticated;
grant execute on function public.nfse_begin_send(text, bigint) to service_role;
