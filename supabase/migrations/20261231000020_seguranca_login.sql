-- PDV Kactu's — migração 020: segurança login (31/12/2026)
-- SQL/NoSQL injection auditados sem furo explorável; correções aqui são
-- brute force, enumeração e authentication bypass/revogação.
begin;

-- Credencial vazia/tombstone nunca autentica; troca obrigatória vale no
-- servidor (RLS/apply_diff), não só na tela.
create or replace function private.is_staff()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.users u
    join private.credentials c on c.user_id = u.id
    where u.id = private.current_app_user_id()
      and (private.claim_app_role() is null or u.role = private.claim_app_role())
      and u.role in ('admin','caixa','tecnico') and u.active
      and c.hash is not null and c.salt is not null and not c.must_change_pin
      and (private.jwt_claims() ->> 'pdv_token_version' is null
           or c.token_version = (private.jwt_claims() ->> 'pdv_token_version')::int)
  )
$$;
create or replace function private.is_admin()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.users u
    join private.credentials c on c.user_id = u.id
    where u.id = private.current_app_user_id()
      and u.role = 'admin'
      and (private.claim_app_role() is null or private.claim_app_role() = 'admin')
      and u.active
      and c.hash is not null and c.salt is not null and not c.must_change_pin
      and (private.jwt_claims() ->> 'pdv_token_version' is null
           or c.token_version = (private.jwt_claims() ->> 'pdv_token_version')::int)
  )
$$;
create or replace function private.is_admin_or_caixa()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.users u
    join private.credentials c on c.user_id = u.id
    where u.id = private.current_app_user_id()
      and u.role in ('admin','caixa')
      and (private.claim_app_role() is null or u.role = private.claim_app_role())
      and u.active
      and c.hash is not null and c.salt is not null and not c.must_change_pin
      and (private.jwt_claims() ->> 'pdv_token_version' is null
           or c.token_version = (private.jwt_claims() ->> 'pdv_token_version')::int)
  )
$$;

-- Reserva atômica ANTES de conferir o PIN: teto real de 5 tentativas
-- mesmo com requisições paralelas. Lock expirado decai (não re-trava
-- com 1 erro para sempre). Sem hash, não cria credencial.
create or replace function public.auth_begin_login_attempt(p_user_id text)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare v_failed int; v_locked timestamptz;
begin
  select failed_attempts, locked_until into v_failed, v_locked
    from private.credentials
   where user_id = p_user_id and hash is not null and salt is not null
   for update;
  if not found then return false; end if;
  if v_locked is not null and v_locked > now() then return false; end if;
  v_failed := case when v_locked is not null and v_locked <= now() then 1
                   else coalesce(v_failed,0) + 1 end;
  update private.credentials
     set failed_attempts = v_failed,
         locked_until = case when v_failed >= 5 then now() + interval '15 minutes' else null end,
         updated_at = now()
   where user_id = p_user_id;
  return true;
end $$;

-- Falha registrada fora do login (ex.: PIN atual no change-pin):
-- nunca cria credencial vazia; lock expirado decai.
create or replace function public.auth_record_login_failure(p_user_id text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare v_failed int; v_locked timestamptz;
begin
  update private.credentials as c
     set failed_attempts = case when c.locked_until is not null and c.locked_until <= now()
                                then 1 else c.failed_attempts + 1 end,
         locked_until = case
           when (case when c.locked_until is not null and c.locked_until <= now()
                      then 1 else c.failed_attempts + 1 end) >= 5
           then now() + interval '15 minutes' else null end,
         updated_at = now()
   where c.user_id = p_user_id and c.hash is not null and c.salt is not null
  returning c.failed_attempts, c.locked_until into v_failed, v_locked;
  return jsonb_build_object('failedAttempts', coalesce(v_failed,0), 'lockedUntil', v_locked);
end $$;

-- Excluir credenciais = tombstone revogado (token_version sobe, hash
-- some, passkeys revogadas), nunca apaga a linha a ponto de JWT antigo
-- ressuscitar com uma tentativa errada.
create or replace function public.auth_delete_credentials(
  p_user_id text, p_actor_user_id text default null
) returns boolean language plpgsql security definer set search_path = ''
as $$
begin
  delete from private.refresh_tokens where user_id = p_user_id;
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

-- Desafio passkey vinculado e consumido atomicamente (um vencedor).
create or replace function public.passkey_consume_challenge(
  p_id uuid, p_purpose text, p_user_id text default null
) returns text language plpgsql security definer set search_path = ''
as $$
declare v_challenge text;
begin
  update public.passkey_challenges
     set consumed_at = now()
   where id = p_id and purpose = p_purpose
     and (p_user_id is null or user_id = p_user_id)
     and consumed_at is null and expires_at > now()
  returning challenge into v_challenge;
  return v_challenge;
end $$;

alter function public.nfse_begin_send(text, bigint) set search_path = '';
alter function public.auth_refresh_token_owner(text) set search_path = '';

revoke all on function public.auth_begin_login_attempt(text),
  public.passkey_consume_challenge(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.auth_begin_login_attempt(text),
  public.passkey_consume_challenge(uuid, text, text)
  to service_role;

-- Tabela/função futura em public não nasce aberta por descuido.
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on functions from public, anon, authenticated;

commit;
