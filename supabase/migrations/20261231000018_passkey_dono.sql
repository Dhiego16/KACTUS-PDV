-- Chave de acesso (Face ID / Windows Hello / QR do iPhone) só do Dono
-- (31/12/2026). PIN continua reserva; atendente/técnico inalterados.
-- Tabelas fechadas: RLS ligado, sem grant para anon/authenticated,
-- só o servidor (service_role) lê/escreve via /api/passkey.
create table if not exists public.passkey_credentials (
  credential_id text primary key,
  user_id text not null,
  public_key text not null,
  counter bigint not null default 0,
  transports text[] not null default '{}',
  device_type text not null default '',
  backed_up boolean not null default false,
  name text not null default 'Aparelho do dono',
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index if not exists passkey_credentials_user_idx
  on public.passkey_credentials(user_id) where revoked_at is null;
create table if not exists public.passkey_challenges (
  id uuid primary key default gen_random_uuid(),
  user_id text,
  purpose text not null check (purpose in ('register','login','stepup')),
  challenge text not null,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists passkey_challenges_open_idx
  on public.passkey_challenges(purpose, expires_at) where consumed_at is null;
alter table public.passkey_credentials enable row level security;
alter table public.passkey_challenges enable row level security;
revoke all on public.passkey_credentials, public.passkey_challenges from public, anon, authenticated;
grant all on public.passkey_credentials, public.passkey_challenges to service_role;
