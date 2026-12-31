-- Aparelho confiável do Dono (31/12/2026): depois de confirmar o
-- Face ID uma vez, este aparelho fica lembrado por 30 dias num cookie
-- próprio (pdv_trusted), separado da sessão. Sair ou entrar como
-- técnico/atendente NÃO apaga a lembrança; PIN certo do Dono entra
-- direto e renova os 30 dias (rotação do token). Aparelho novo
-- continua PIN + Face ID. Revogar chave, encerrar sessões do Dono,
-- trocar o PIN ou excluir credenciais apaga os aparelhos confiáveis.
-- Só o sha256 do token fica no banco; tabela fechada (service_role).
create table if not exists private.trusted_devices (
  id uuid primary key default gen_random_uuid(),
  user_id text not null references public.users (id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  last_used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists trusted_devices_user_idx
  on private.trusted_devices (user_id);
alter table private.trusted_devices enable row level security;
revoke all on private.trusted_devices from public, anon, authenticated;

create or replace function public.auth_create_trusted_device(
  p_user_id text, p_token_hash text, p_expires_at timestamptz
) returns boolean
language sql security definer set search_path = ''
as $$
  insert into private.trusted_devices (user_id, token_hash, expires_at)
  values (p_user_id, p_token_hash, p_expires_at)
  on conflict (token_hash) do nothing;
  select true
$$;

-- Confere o aparelho confiável e já rotaciona o token (o antigo morre):
-- devolve o user_id dono do aparelho, ou null se inválido/expirado.
create or replace function public.auth_rotate_trusted_device(
  p_old_token_hash text, p_new_token_hash text, p_expires_at timestamptz
) returns text
language plpgsql security definer set search_path = ''
as $$
declare v_user text;
begin
  update private.trusted_devices
     set token_hash = p_new_token_hash, expires_at = p_expires_at,
         last_used_at = now()
   where token_hash = p_old_token_hash
     and revoked_at is null and expires_at > now()
  returning user_id into v_user;
  return v_user;
end $$;

create or replace function public.auth_revoke_trusted_devices(p_user_id text)
returns boolean
language sql security definer set search_path = ''
as $$
  update private.trusted_devices set revoked_at = now()
   where user_id = p_user_id and revoked_at is null;
  select true
$$;

-- Encerrar sessões do Dono apaga também os aparelhos confiáveis.
create or replace function public.auth_revoke_refresh_tokens(p_user_id text)
returns boolean
language sql security definer set search_path = ''
as $$
  update private.refresh_tokens set revoked_at = now()
   where user_id = p_user_id and revoked_at is null;
  update private.trusted_devices set revoked_at = now()
   where user_id = p_user_id and revoked_at is null;
  select true
$$;

-- Trocar o PIN apaga os aparelhos confiáveis (versão da migração 004
-- + a linha de trusted_devices).
create or replace function public.auth_set_pin(
  p_user_id text, p_salt text, p_hash text, p_params jsonb,
  p_actor_user_id text default null
)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_version int;
begin
  if p_salt is null or p_hash is null then
    raise exception 'invalid_hash' using errcode = 'P0001';
  end if;
  insert into private.credentials as c
    (user_id, salt, hash, params, failed_attempts, locked_until, pin_updated_at, must_change_pin)
  values (p_user_id, p_salt, p_hash, coalesce(p_params, '{}'::jsonb), 0, null, now(), false)
  on conflict (user_id) do update
    set salt = p_salt, hash = p_hash, params = coalesce(p_params, '{}'::jsonb),
        failed_attempts = 0, locked_until = null,
        token_version = c.token_version + 1,
        pin_updated_at = now(), updated_at = now(), must_change_pin = false
  returning c.token_version into v_version;

  update private.refresh_tokens set revoked_at = now()
   where user_id = p_user_id and revoked_at is null;
  update private.trusted_devices set revoked_at = now()
   where user_id = p_user_id and revoked_at is null;

  insert into private.audit_log (actor_user_id, action, detail)
  values (p_actor_user_id, 'set_pin', jsonb_build_object('user_id', p_user_id));

  return jsonb_build_object('tokenVersion', v_version);
end $$;

-- Excluir credenciais apaga os aparelhos confiáveis (versão da
-- migração 020 + a linha de trusted_devices).
create or replace function public.auth_delete_credentials(
  p_user_id text, p_actor_user_id text default null
) returns boolean language plpgsql security definer set search_path = ''
as $$
begin
  delete from private.refresh_tokens where user_id = p_user_id;
  delete from private.trusted_devices where user_id = p_user_id;
  insert into private.credentials as c
    (user_id, salt, hash, params, failed_attempts, locked_until, must_change_pin, token_version)
  values (p_user_id, null, null, null, 0, null, true, 2)
  on conflict (user_id) do update
    set salt = null, hash = null, params = null, failed_attempts = 0,
        locked_until = null, must_change_pin = true,
        token_version = c.token_version + 1, updated_at = now();
  update public.passkey_credentials set revoked_at = now()
   where user_id = p_user_id and revoked_at is null;
  insert into private.audit_log (actor_user_id, action, detail)
  values (p_actor_user_id, 'delete_credentials', jsonb_build_object('user_id', p_user_id));
  return true;
end $$;

revoke all on function public.auth_create_trusted_device(text, text, timestamptz),
  public.auth_rotate_trusted_device(text, text, timestamptz),
  public.auth_revoke_trusted_devices(text)
  from public, anon, authenticated;
grant execute on function public.auth_create_trusted_device(text, text, timestamptz),
  public.auth_rotate_trusted_device(text, text, timestamptz),
  public.auth_revoke_trusted_devices(text)
  to service_role;
