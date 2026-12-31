-- NFS-e: contato/endereço do tomador e retenção do ISSQN pelo tomador
-- (31/12/2026). Comparação nota PDV 15 x manual 11: a manual tinha
-- retenção (tpRetISSQN=2) e por isso BC/alíquota/ISSQN apurado; sem
-- retenção no Simples a pAliq é proibida (E0625).
alter table public.nfse_invoices
  add column if not exists taker_phone text not null default '',
  add column if not exists taker_email text not null default '',
  add column if not exists taker_address text not null default '',
  add column if not exists taker_district text not null default '',
  add column if not exists taker_cep text not null default '',
  add column if not exists taker_city_code text not null default '5220454',
  add column if not exists iss_retention smallint not null default 1
    check (iss_retention in (1, 2));
