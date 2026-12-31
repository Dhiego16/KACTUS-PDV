-- PIN do Dono não abre sozinho em aparelho novo depois do Face ID
-- cadastrado (31/12/2026): PIN certo pede a chave de acesso; aparelho
-- conhecido = cookie de renovação válido do próprio Dono. Tentativas
-- registradas para ele ver no painel (alerta), sem dado de cliente.
create table if not exists public.passkey_login_attempts (
  id bigint generated always as identity primary key,
  user_id text,
  kind text not null check (kind in ('pin_errado','pin_ok_aguardando_faceid','pin_aparelho_conhecido','faceid_ok','faceid_falha')),
  ip text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists passkey_attempts_recent_idx
  on public.passkey_login_attempts(created_at desc);
alter table public.passkey_login_attempts enable row level security;
revoke all on public.passkey_login_attempts from public, anon, authenticated;
grant all on public.passkey_login_attempts to service_role;

-- Dono do cookie de renovação válido (aparelho conhecido), só servidor.
create or replace function public.auth_refresh_token_owner(p_token_hash text)
returns text
language sql
security definer
set search_path = private, public
as $$
  select user_id from private.refresh_tokens
  where token_hash = p_token_hash and revoked_at is null and used_at is null and expires_at > now()
  limit 1;
$$;
revoke all on function public.auth_refresh_token_owner(text) from public, anon, authenticated;
grant execute on function public.auth_refresh_token_owner(text) to service_role;
