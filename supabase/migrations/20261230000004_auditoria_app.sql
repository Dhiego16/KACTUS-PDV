-- =====================================================================
-- PDV Kactu's — migração 004: auditoria app/API (30/12/2026)
--
-- 1. Troca obrigatória de senha fraca: private.credentials ganha
--    must_change_pin. O login marca quando a senha usada é fraca/óbvia
--    (ex.: a inicial antiga dos acessos seedados) ou veio do bootstrap
--    por variável de servidor; auth_set_pin limpa a marca; login e
--    refresh devolvem mustChangePin para a tela obrigar a troca antes
--    de usar o PDV (refresh na abertura não burla). Quem já tem senha
--    própria não óbvia não é afetado. Nenhuma senha é trocada aqui.
-- 2. Consulta pública com OS duplicadas: public_order_status escolhe
--    a OS do cliente cujo telefone confere (mais recente entre as do
--    mesmo cliente), em vez da primeira linha do número.
--
-- Compatível com o código anterior durante o deploy: parâmetro novo
-- de auth_record_login_success é opcional (default null = mantém) e
-- os campos novos no jsonb são ignorados por quem não conhece.
-- Idempotente. Nenhum dado apagado; tabelas de backup intocadas.
-- =====================================================================

alter table private.credentials
  add column if not exists must_change_pin boolean not null default false;

create or replace function public.auth_lookup_user(p_username text)
returns jsonb
language sql security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'user', jsonb_build_object(
      'id', u.id, 'authUuid', u.auth_uuid, 'name', u.name, 'role', u.role),
    'credential', case when c.user_id is null then null else jsonb_build_object(
      'salt', c.salt, 'hash', c.hash, 'params', c.params,
      'failedAttempts', c.failed_attempts,
      'lockedUntil', c.locked_until,
      'tokenVersion', c.token_version,
      'mustChangePin', c.must_change_pin) end
  )
  from public.users u
  left join private.credentials c on c.user_id = u.id
  where lower(btrim(u.name)) = lower(btrim(coalesce(p_username, '')))
    and u.active
$$;

-- Falha de login: incrementa atomicamente; 5 falhas = trava 15 min
-- (mesma régua atual). Cria o registro se ainda não houver credencial.
create or replace function public.auth_record_login_failure(p_user_id text)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_failed int;
  v_locked timestamptz;
begin
  insert into private.credentials as c (user_id, failed_attempts, locked_until)
  values (p_user_id, 1, null)
  on conflict (user_id) do update
    set failed_attempts = c.failed_attempts + 1,
        locked_until = case when c.failed_attempts + 1 >= 5
                            then now() + interval '15 minutes'
                            else c.locked_until end,
        updated_at = now()
  returning c.failed_attempts, c.locked_until into v_failed, v_locked;
  return jsonb_build_object('failedAttempts', v_failed, 'lockedUntil', v_locked);
end $$;

create or replace function public.auth_lookup_user_by_id(p_user_id text)
returns jsonb
language sql security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'user', jsonb_build_object(
      'id', u.id, 'authUuid', u.auth_uuid, 'name', u.name,
      'role', u.role, 'active', u.active),
    'credential', case when c.user_id is null then null else jsonb_build_object(
      'salt', c.salt, 'hash', c.hash, 'params', c.params,
      'failedAttempts', c.failed_attempts,
      'lockedUntil', c.locked_until,
      'tokenVersion', c.token_version,
      'mustChangePin', c.must_change_pin) end
  )
  from public.users u
  left join private.credentials c on c.user_id = u.id
  where u.id = p_user_id
$$;

revoke all on function public.auth_lookup_user_by_id(text)
  from public, anon, authenticated;
grant execute on function public.auth_lookup_user_by_id(text) to service_role;

-- Importação em massa (migração Firestore -> Supabase): upsert de um
-- lote de linhas já mapeadas, SEM gerar sync_changes (a primeira carga
-- do cliente é leitura completa + cursor no fim do log) e sem trava de
-- época de cliente. SÓ service_role (script de migração no servidor);
-- tabela sai de lista fechada e coluna é validada como no apply_diff.
create or replace function public.import_rows(
  p_table text, p_rows jsonb, p_epoch int
)
returns int
language plpgsql security definer
set search_path = ''
as $$
declare
  v_row jsonb;
  v_count int := 0;
begin
  if p_table not in (
    'users','settings','counters','panel_credits','whatsapp_heartbeat',
    'customers','products','orders','order_photos','sales','expenses',
    'cash_sessions','notifications','compatibilities','subscriptions'
  ) then
    raise exception 'invalid_import: tabela não permitida' using errcode = 'P0001';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array'
     or jsonb_array_length(p_rows) > 1000 then
    raise exception 'invalid_import: lote inválido' using errcode = 'P0001';
  end if;
  perform set_config('pdv.skip_sync_changes', 'on', true);
  perform set_config('pdv.internal_write', 'on', true);
  for v_row in select e from jsonb_array_elements(p_rows) e loop
    if p_table in ('settings', 'counters', 'panel_credits', 'whatsapp_heartbeat') then
      -- Singletons id=1: mesmo upsert genérico, id numérico.
      perform private.apply_diff_upsert(
        p_table, v_row || jsonb_build_object('id', 1), p_epoch);
    else
      perform private.apply_diff_upsert(p_table, v_row, p_epoch);
    end if;
    v_count := v_count + 1;
  end loop;
  return v_count;
end $$;

create or replace function public.auth_record_login_success(
  p_user_id text, p_salt text default null, p_hash text default null,
  p_params jsonb default null,
  p_must_change_pin boolean default null
)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_version int;
begin
  insert into private.credentials as c
    (user_id, salt, hash, params, failed_attempts, locked_until, last_login_at, must_change_pin)
  values (p_user_id, p_salt, p_hash, coalesce(p_params, '{}'::jsonb), 0, null, now(), coalesce(p_must_change_pin, false))
  on conflict (user_id) do update
    set salt = coalesce(p_salt, c.salt),
        hash = coalesce(p_hash, c.hash),
        params = coalesce(p_params, c.params),
        failed_attempts = 0,
        locked_until = null,
        last_login_at = now(),
        must_change_pin = coalesce(p_must_change_pin, c.must_change_pin),
        updated_at = now()
  returning c.token_version into v_version;
  return jsonb_build_object('tokenVersion', v_version);
end $$;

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

  insert into private.audit_log (actor_user_id, action, detail)
  values (p_actor_user_id, 'set_pin', jsonb_build_object('user_id', p_user_id));

  return jsonb_build_object('tokenVersion', v_version);
end $$;

create or replace function public.auth_rotate_refresh_token(
  p_old_token_hash text, p_new_token_hash text, p_expires_at timestamptz
)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_old private.refresh_tokens%rowtype;
  v_new_id uuid;
  v_user jsonb;
begin
  select * into v_old from private.refresh_tokens
   where token_hash = p_old_token_hash for update;
  if v_old.id is null then
    return jsonb_build_object('result', 'invalid');
  end if;
  if v_old.used_at is not null then
    update private.refresh_tokens set revoked_at = now()
     where family_id = v_old.family_id and revoked_at is null;
    insert into private.audit_log (actor_user_id, action, detail)
    values (v_old.user_id, 'refresh_token_reuse',
            jsonb_build_object('family_id', v_old.family_id));
    return jsonb_build_object('result', 'reuse_detected');
  end if;
  if v_old.revoked_at is not null or v_old.expires_at <= now() then
    return jsonb_build_object('result', 'invalid');
  end if;

  select jsonb_build_object(
           'id', u.id, 'authUuid', u.auth_uuid, 'name', u.name, 'role', u.role,
           'tokenVersion', c.token_version,
           'mustChangePin', c.must_change_pin)
    into v_user
    from public.users u
    join private.credentials c on c.user_id = u.id
   where u.id = v_old.user_id and u.active
     and c.token_version = v_old.token_version and c.hash is not null;
  if v_user is null then
    return jsonb_build_object('result', 'invalid');
  end if;

  insert into private.refresh_tokens
    (user_id, token_hash, family_id, token_version, expires_at)
  values (v_old.user_id, p_new_token_hash, v_old.family_id,
          v_old.token_version, p_expires_at)
  returning id into v_new_id;

  update private.refresh_tokens
     set used_at = now(), replaced_by = v_new_id
   where id = v_old.id;

  return jsonb_build_object('result', 'ok', 'user', v_user);
end $$;

create or replace function public.public_order_status(
  p_number int, p_phone text, p_ip_hash text
)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
  v_warranty_months int;
  v_shop_phone text;
  v_total numeric;
begin
  if p_ip_hash is null or btrim(p_ip_hash) = '' then
    return jsonb_build_object('result', 'rate_limited');
  end if;
  if not private.rate_limit_consume('status-ip:' || p_ip_hash, 20, 60) then
    return jsonb_build_object('result', 'rate_limited');
  end if;
  if p_number is null
     or private.rate_limit_exceeded('status-number:' || p_number::text, 30, 3600) then
    return jsonb_build_object('result',
      case when p_number is null then 'not_found' else 'rate_limited' end);
  end if;

  -- OS duplicadas com o mesmo número (auditoria 30/12/2026): escolhe
  -- a do cliente cujo telefone confere — a mais recente se houver mais
  -- de uma do mesmo cliente. Nunca a primeira que aparecer (o antigo
  -- select sem order/limit era um limit(1) cego) e nunca dado de
  -- outro cliente: sem telefone conferindo, é not_found genérico.
  select o.* into v_order
    from public.orders o
    join public.customers c on c.id = o.customer_id
   where o.number = p_number
     and private.phone_matches(c.phone, p_phone)
   order by o.created_at desc, o.id desc
   limit 1;

  if v_order.id is null then
    perform private.rate_limit_record('status-number:' || p_number::text, 3600);
    return jsonb_build_object('result', 'not_found');
  end if;

  select warranty_months, phone into v_warranty_months, v_shop_phone
    from public.settings where id = 1;

  v_total := greatest(0,
    v_order.labor_cost
    + coalesce((
        select sum((elem ->> 'price')::numeric * (elem ->> 'qty')::numeric)
          from jsonb_array_elements(v_order.parts) as elem
      ), 0)
    - v_order.discount);

  return jsonb_build_object(
    'result', 'ok',
    'data', jsonb_build_object(
      'number', v_order.number,
      'status', v_order.status,
      'deviceBrand', v_order.device_brand,
      'deviceModel', v_order.device_model,
      'expectedDate', v_order.expected_date,
      'diagnosis', v_order.diagnosis,
      'serviceDone', v_order.service_done,
      'total', v_total,
      'paid', v_order.paid,
      'warrantyMonths', coalesce(v_warranty_months, 3),
      'warrantyValidUntil', case
        when v_order.status = 'Entregue' and v_order.delivered_at is not null
        then to_char(
          ((v_order.delivered_at at time zone 'America/Sao_Paulo')::date
            + make_interval(months => coalesce(v_warranty_months, 3)))::date,
          'YYYY-MM-DD')
        else null end,
      'shopPhone', coalesce(v_shop_phone, '')
    )
  );
end $$;

-- Assinatura antiga (4 args) sai depois da nova existir, para o
-- PostgREST não ficar ambíguo nem o login cair no meio da migração.
drop function if exists public.auth_record_login_success(text, text, text, jsonb);

revoke all on function
  public.auth_lookup_user(text),
  public.auth_lookup_user_by_id(text),
  public.auth_record_login_success(text, text, text, jsonb, boolean),
  public.auth_set_pin(text, text, text, jsonb, text),
  public.auth_rotate_refresh_token(text, text, timestamptz),
  public.public_order_status(int, text, text)
  from public, anon, authenticated;
grant execute on function
  public.auth_lookup_user(text),
  public.auth_lookup_user_by_id(text),
  public.auth_record_login_success(text, text, text, jsonb, boolean),
  public.auth_set_pin(text, text, text, jsonb, text),
  public.auth_rotate_refresh_token(text, text, timestamptz),
  public.public_order_status(int, text, text)
  to service_role;
