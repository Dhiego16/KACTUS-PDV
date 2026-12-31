-- PDV Kactu's — migração 022: acesso do Técnico (31/12/2026)
-- Pedido do Dhiego: técnico só Ordens de serviço, Compatibilidade e
-- Configurações básicas (trocar a própria senha). Sem Avisos/mensagens
-- automáticas, dados da loja, estoque, financeiro, notas, assinaturas
-- ou aparelhos — na tela e no servidor.
--
-- O que o técnico continua podendo, porque a OS precisa:
--   - ler users/settings/counters/customers/products (nomes, dados da
--     loja no cabeçalho/modelo, cliente e peça da OS);
--   - escrever orders/order_photos/compatibilities;
--   - criar cliente novo ao abrir OS e o aviso novo que a mudança de
--     status da OS gera (quem vê/gerencia a fila é dono/atendente);
--   - baixa de estoque da peça lançada na OS (stock_deltas/adjust_stock);
--   - reservar número de OS e trocar a própria senha (change-pin).
begin;

create or replace function private.is_tecnico()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.users u
    join private.credentials c on c.user_id = u.id
    where u.id = private.current_app_user_id()
      and u.role = 'tecnico'
      and (private.claim_app_role() is null or private.claim_app_role() = 'tecnico')
      and u.active
      and c.hash is not null and c.salt is not null and not c.must_change_pin
      and (private.jwt_claims() ->> 'pdv_token_version' is null
           or c.token_version = (private.jwt_claims() ->> 'pdv_token_version')::int)
  )
$$;
revoke all on function private.is_tecnico() from public, anon;
grant execute on function private.is_tecnico() to authenticated, service_role;

-- RLS: financeiro/assinatura só dono/atendente (leitura também).
do $$
declare t text;
begin
  foreach t in array array['sales','expenses','cash_sessions','subscriptions'] loop
    execute format('drop policy if exists staff_select on public.%I', t);
    execute format('drop policy if exists staff_insert on public.%I', t);
    execute format('drop policy if exists staff_update on public.%I', t);
    execute format('drop policy if exists staff_delete on public.%I', t);
    execute format('drop policy if exists admin_caixa_select on public.%I', t);
    execute format('drop policy if exists admin_caixa_insert on public.%I', t);
    execute format('drop policy if exists admin_caixa_update on public.%I', t);
    execute format('drop policy if exists admin_caixa_delete on public.%I', t);
    execute format('create policy admin_caixa_select on public.%I for select to authenticated using ((select private.is_admin_or_caixa()))', t);
    execute format('create policy admin_caixa_insert on public.%I for insert to authenticated with check ((select private.is_admin_or_caixa()))', t);
    execute format('create policy admin_caixa_update on public.%I for update to authenticated using ((select private.is_admin_or_caixa())) with check ((select private.is_admin_or_caixa()))', t);
    execute format('create policy admin_caixa_delete on public.%I for delete to authenticated using ((select private.is_admin_or_caixa()))', t);
  end loop;
end $$;

-- Aparelhos: técnico nem lê.
drop policy if exists staff_select on public.device_sales;
drop policy if exists admin_caixa_select on public.device_sales;
create policy admin_caixa_select on public.device_sales
  for select to authenticated using ((select private.is_admin_or_caixa()));

-- Avisos: técnico só insere o aviso que a OS dele gera; ler, editar,
-- marcar enviado e descartar é dono/atendente.
drop policy if exists staff_select on public.notifications;
drop policy if exists staff_update on public.notifications;
drop policy if exists staff_delete on public.notifications;
drop policy if exists admin_caixa_select on public.notifications;
drop policy if exists admin_caixa_update on public.notifications;
drop policy if exists admin_caixa_delete on public.notifications;
create policy admin_caixa_select on public.notifications
  for select to authenticated using ((select private.is_admin_or_caixa()));
create policy admin_caixa_update on public.notifications
  for update to authenticated
  using ((select private.is_admin_or_caixa()))
  with check ((select private.is_admin_or_caixa()));
create policy admin_caixa_delete on public.notifications
  for delete to authenticated using ((select private.is_admin_or_caixa()));

-- Clientes: técnico lê e cria (abrir OS); editar/excluir é dono/atendente.
drop policy if exists staff_update on public.customers;
drop policy if exists staff_delete on public.customers;
drop policy if exists admin_caixa_update on public.customers;
drop policy if exists admin_caixa_delete on public.customers;
create policy admin_caixa_update on public.customers
  for update to authenticated
  using ((select private.is_admin_or_caixa()))
  with check ((select private.is_admin_or_caixa()));
create policy admin_caixa_delete on public.customers
  for delete to authenticated using ((select private.is_admin_or_caixa()));

-- Produtos/estoque: técnico lê a peça da OS; cadastrar/editar/excluir é
-- dono/atendente (a baixa da peça vai por stock_deltas/adjust_stock).
drop policy if exists staff_insert on public.products;
drop policy if exists staff_update on public.products;
drop policy if exists staff_delete on public.products;
drop policy if exists admin_caixa_insert on public.products;
drop policy if exists admin_caixa_update on public.products;
drop policy if exists admin_caixa_delete on public.products;
create policy admin_caixa_insert on public.products
  for insert to authenticated with check ((select private.is_admin_or_caixa()));
create policy admin_caixa_update on public.products
  for update to authenticated
  using ((select private.is_admin_or_caixa()))
  with check ((select private.is_admin_or_caixa()));
create policy admin_caixa_delete on public.products
  for delete to authenticated using ((select private.is_admin_or_caixa()));

-- Créditos do painel e sinal do WhatsApp: dono/atendente.
drop policy if exists panel_credits_select on public.panel_credits;
drop policy if exists panel_credits_update on public.panel_credits;
create policy panel_credits_select on public.panel_credits
  for select to authenticated using ((select private.is_admin_or_caixa()));
create policy panel_credits_update on public.panel_credits
  for update to authenticated
  using ((select private.is_admin_or_caixa()))
  with check ((select private.is_admin_or_caixa()));
drop policy if exists heartbeat_select on public.whatsapp_heartbeat;
drop policy if exists heartbeat_insert on public.whatsapp_heartbeat;
drop policy if exists heartbeat_update on public.whatsapp_heartbeat;
create policy heartbeat_select on public.whatsapp_heartbeat
  for select to authenticated using ((select private.is_admin_or_caixa()));
create policy heartbeat_insert on public.whatsapp_heartbeat
  for insert to authenticated with check ((select private.is_admin_or_caixa()));
create policy heartbeat_update on public.whatsapp_heartbeat
  for update to authenticated
  using ((select private.is_admin_or_caixa()))
  with check ((select private.is_admin_or_caixa()));

-- Delta offline não vaza o que o técnico não pode ver: ele só recebe
-- mudança das tabelas da OS/compatibilidade e das leituras de apoio.
drop policy if exists sync_changes_select on public.sync_changes;
create policy sync_changes_select on public.sync_changes
  for select to authenticated
  using ((select private.is_staff()) and (
    (table_name = 'commission_rules' and (select private.is_admin()))
    or (table_name <> 'commission_rules' and (
      (select private.is_admin_or_caixa())
      or table_name in ('users','settings','counters','customers','products','orders','compatibilities')
    ))
  ));

-- RPCs de venda/aviso/WhatsApp: dono/atendente. (Número de OS, baixa de
-- estoque da peça e troca da própria senha continuam do técnico.)

create or replace function public.reserve_sale_number(p_epoch int, p_floor int default null)
returns int
language plpgsql security definer
set search_path = ''
as $$
declare
  v_reserved int;
begin
  if not private.is_admin_or_caixa() then
    raise exception 'only_admin_or_caixa' using errcode = '42501';
  end if;
  if p_floor is not null and (p_floor < 5001 or p_floor > 100000000) then
    raise exception 'invalid_floor' using errcode = 'P0001';
  end if;
  update public.counters
     set next_sale_number = greatest(next_sale_number, coalesce(p_floor, 5001), 5001) + 1
   where id = 1 and data_epoch = p_epoch
  returning next_sale_number - 1 into v_reserved;
  if v_reserved is null then
    raise exception 'data_epoch_mismatch: recarregar os dados' using errcode = 'P0001';
  end if;
  return v_reserved;
end $$;

create or replace function public.claim_notification(
  p_id text, p_claim_by text, p_claim_name text, p_epoch int,
  p_lease_seconds int default 180
)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_sender text;
  v_row public.notifications%rowtype;
begin
  if not private.is_admin_or_caixa() then
    raise exception 'only_admin_or_caixa' using errcode = '42501';
  end if;
  if p_claim_by is null or btrim(p_claim_by) = '' then
    raise exception 'invalid_claim_by' using errcode = 'P0001';
  end if;
  select whatsapp_enviador_id into v_sender from public.settings where id = 1;
  if v_sender is not null and v_sender <> '' and v_sender <> p_claim_by then
    return jsonb_build_object('claimed', false, 'reason', 'sender_not_designated');
  end if;
  if not exists (select 1 from public.counters where id = 1 and data_epoch = p_epoch) then
    return jsonb_build_object('claimed', false, 'reason', 'data_epoch_mismatch');
  end if;
  perform set_config('pdv.internal_write', 'on', true);

  update public.notifications
     set claim_by = p_claim_by,
         claim_name = p_claim_name,
         claim_at = now(),
         claim_until = now() + make_interval(secs => greatest(30, least(p_lease_seconds, 900)))
   where id = p_id
     and status = 'pendente'
     and data_epoch = p_epoch
     and (claim_until is null or claim_until < now() or claim_by = p_claim_by)
  returning * into v_row;

  if v_row.id is null then
    return jsonb_build_object('claimed', false, 'reason', 'not_pending_or_already_claimed');
  end if;
  return jsonb_build_object('claimed', true, 'notification', to_jsonb(v_row));
end $$;

create or replace function public.claim_next_notification(
  p_claim_by text, p_claim_name text, p_epoch int,
  p_kinds text[] default array['os','unitv'],
  p_lease_seconds int default 180
)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_sender text;
  v_unitv_auto boolean;
  v_id text;
  v_row public.notifications%rowtype;
begin
  if not private.is_admin_or_caixa() then
    raise exception 'only_admin_or_caixa' using errcode = '42501';
  end if;
  if p_claim_by is null or btrim(p_claim_by) = '' then
    raise exception 'invalid_claim_by' using errcode = 'P0001';
  end if;
  select whatsapp_enviador_id, unitv_whatsapp_auto
    into v_sender, v_unitv_auto from public.settings where id = 1;
  if v_sender is not null and v_sender <> '' and v_sender <> p_claim_by then
    return jsonb_build_object('claimed', false, 'reason', 'sender_not_designated');
  end if;
  if not exists (select 1 from public.counters where id = 1 and data_epoch = p_epoch) then
    return jsonb_build_object('claimed', false, 'reason', 'data_epoch_mismatch');
  end if;
  perform set_config('pdv.internal_write', 'on', true);

  select id into v_id
    from public.notifications
   where status = 'pendente'
     and data_epoch = p_epoch
     and kind = any (p_kinds)
     and (kind <> 'unitv' or coalesce(v_unitv_auto, true))
     and (claim_until is null or claim_until < now() or claim_by = p_claim_by)
   order by created_at
   for update skip locked
   limit 1;
  if v_id is null then
    return jsonb_build_object('claimed', false, 'reason', 'queue_empty');
  end if;

  update public.notifications
     set claim_by = p_claim_by,
         claim_name = p_claim_name,
         claim_at = now(),
         claim_until = now() + make_interval(secs => greatest(30, least(p_lease_seconds, 900)))
   where id = v_id
  returning * into v_row;

  return jsonb_build_object('claimed', true, 'notification', to_jsonb(v_row));
end $$;

create or replace function public.finish_notification_claim(
  p_id text, p_claim_by text, p_success boolean,
  p_sent_via text default 'automatico', p_error text default null
)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  v_count int;
begin
  if not private.is_admin_or_caixa() then
    raise exception 'only_admin_or_caixa' using errcode = '42501';
  end if;
  perform set_config('pdv.internal_write', 'on', true);
  if p_success then
    update public.notifications
       set status = 'enviado', sent_at = now(),
           sent_via = case when p_sent_via in ('automatico','manual') then p_sent_via else 'automatico' end,
           auto_error = null, claim_by = null, claim_name = null,
           claim_at = null, claim_until = null
     where id = p_id and status = 'pendente' and claim_by = p_claim_by;
  else
    update public.notifications
       set auto_error = left(coalesce(p_error, 'erro no envio automático'), 500),
           claim_by = null, claim_name = null, claim_at = null, claim_until = null
     where id = p_id and status = 'pendente' and claim_by = p_claim_by;
  end if;
  get diagnostics v_count = row_count;
  return v_count > 0;
end $$;

create or replace function public.whatsapp_heartbeat_beat(
  p_pc_id text, p_pc_name text, p_number text, p_epoch int
)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_row public.whatsapp_heartbeat%rowtype;
begin
  if not private.is_admin_or_caixa() then
    raise exception 'only_admin_or_caixa' using errcode = '42501';
  end if;
  if not exists (select 1 from public.counters
                  where id = 1 and data_epoch = p_epoch) then
    raise exception 'data_epoch_mismatch: recarregar os dados' using errcode = 'P0001';
  end if;
  perform set_config('pdv.internal_write', 'on', true);
  insert into public.whatsapp_heartbeat as h
    (id, sender_id, sender_name, sender_number, sender_since, last_seen_at)
  values (1, p_pc_id, p_pc_name, p_number, now(), now())
  on conflict (id) do update
    set sender_since = case
          when h.sender_id = p_pc_id
           and h.last_seen_at > now() - interval '12 minutes'
           and h.sender_since is not null
          then h.sender_since else now() end,
        sender_id = p_pc_id,
        sender_name = p_pc_name,
        sender_number = p_number,
        last_seen_at = now()
  returning * into v_row;
  return to_jsonb(v_row);
end $$;

create or replace function public.whatsapp_register_blocked(
  p_pc_id text, p_pc_name text, p_epoch int
)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_row public.whatsapp_heartbeat%rowtype;
begin
  if not private.is_admin_or_caixa() then
    raise exception 'only_admin_or_caixa' using errcode = '42501';
  end if;
  if not exists (select 1 from public.counters
                  where id = 1 and data_epoch = p_epoch) then
    raise exception 'data_epoch_mismatch: recarregar os dados' using errcode = 'P0001';
  end if;
  perform set_config('pdv.internal_write', 'on', true);
  insert into public.whatsapp_heartbeat as h (id, blocked_id, blocked_name, blocked_at)
  values (1, p_pc_id, p_pc_name, now())
  on conflict (id) do update
    set blocked_id = p_pc_id, blocked_name = p_pc_name, blocked_at = now()
  returning * into v_row;
  return to_jsonb(v_row);
end $$;

-- apply_diff com a trava do técnico (security definer: RLS não basta).
create or replace function public.apply_diff(p_diff jsonb)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_diff_id text := nullif(btrim(coalesce(p_diff ->> 'diff_id', '')), '');
  v_epoch int;
  v_current_epoch int;
  v_is_admin boolean;
  v_item jsonb;
  v_table text;
  v_counts jsonb := jsonb_build_object(
    'upserts', 0, 'patches', 0, 'stockDeltas', 0, 'deletes', 0);
  v_total int;
  v_photo_orders text[] := '{}';
  -- Ordem de escrita (pais antes de filhos) e de delete (inversa).
  v_write_order text[] := array[
    'users','customers','products','subscriptions','compatibilities',
    'orders','order_photos','sales','device_sales','receivables','commission_rules','expenses','cash_sessions',
    'notifications'];
  v_delete_order text[] := array[
    'order_photos','notifications','commission_rules','receivables','device_sales','sales','expenses','cash_sessions',
    'orders','subscriptions','compatibilities','products','customers',
    'users'];
begin
  if not private.is_staff() then
    raise exception 'not_staff' using errcode = '42501';
  end if;
  if p_diff is null or jsonb_typeof(p_diff) <> 'object' or v_diff_id is null then
    raise exception 'invalid_diff: diff_id obrigatório' using errcode = 'P0001';
  end if;
  v_epoch := (p_diff ->> 'data_epoch')::int;
  select data_epoch into v_current_epoch from public.counters where id = 1;
  if v_epoch is null or v_current_epoch is null or v_epoch <> v_current_epoch then
    raise exception 'data_epoch_mismatch: recarregar os dados' using errcode = 'P0001';
  end if;

  -- Idempotência: replay do mesmo lote não aplica de novo.
  if exists (select 1 from private.applied_diffs where diff_id = v_diff_id) then
    return jsonb_build_object('applied', true, 'duplicate', true,
                              'dataEpoch', v_current_epoch);
  end if;

  v_total :=
    coalesce(jsonb_array_length(p_diff -> 'upserts'), 0)
    + coalesce(jsonb_array_length(p_diff -> 'patches'), 0)
    + coalesce(jsonb_array_length(p_diff -> 'stock_deltas'), 0)
    + coalesce(jsonb_array_length(p_diff -> 'deletes'), 0);
  if v_total > 1000 then
    raise exception 'invalid_diff: lote acima de 1000 escritas' using errcode = 'P0001';
  end if;

  v_is_admin := private.is_admin();
  -- users/settings: só admin (espelho de firestore.rules).
  if not v_is_admin then
    if (p_diff -> 'settings') is not null
       and jsonb_typeof(p_diff -> 'settings') = 'object' then
      raise exception 'only_admin: settings' using errcode = '42501';
    end if;
    if exists (
      select 1 from jsonb_array_elements(coalesce(p_diff -> 'upserts', '[]'::jsonb)) e
       where e ->> 'table' in ('users','commission_rules')
      union all
      select 1 from jsonb_array_elements(coalesce(p_diff -> 'patches', '[]'::jsonb)) e
       where e ->> 'table' in ('users','commission_rules')
      union all
      select 1 from jsonb_array_elements(coalesce(p_diff -> 'deletes', '[]'::jsonb)) e
       where e ->> 'table' in ('users','commission_rules')
    ) then
      raise exception 'only_admin: users/commission_rules' using errcode = '42501';
    end if;
  end if;

  -- device_sales: só admin/caixa escreve (técnico só lê). O apply_diff
  -- é security definer, então a RLS não barra — a conferência é aqui,
  -- igual à de users/settings acima.
  if not private.is_admin_or_caixa() then
    if exists (
      select 1 from jsonb_array_elements(coalesce(p_diff -> 'upserts', '[]'::jsonb)) e
       where e ->> 'table' in ('device_sales','receivables')
      union all
      select 1 from jsonb_array_elements(coalesce(p_diff -> 'patches', '[]'::jsonb)) e
       where e ->> 'table' in ('device_sales','receivables')
      union all
      select 1 from jsonb_array_elements(coalesce(p_diff -> 'deletes', '[]'::jsonb)) e
       where e ->> 'table' in ('device_sales','receivables')
    ) then
      raise exception 'only_admin_or_caixa: device_sales/receivables' using errcode = '42501';
    end if;
  end if;


  -- Técnico (31/12/2026): só OS, compatibilidade e configuração básica.
  -- No diff ele só escreve orders/order_photos/compatibilities, cliente
  -- NOVO (abrir OS), aviso NOVO gerado pela OS (status mudou; quem vê e
  -- gerencia a fila é dono/atendente) e baixa de estoque da peça da OS
  -- (stock_deltas). Todo o resto — venda, caixa, despesa, assinatura,
  -- aparelho, contas a receber, comissão, produto, equipe, settings e
  -- créditos — é recusado aqui, porque apply_diff é security definer e
  -- a RLS sozinha não barra este caminho.
  if not private.is_admin_or_caixa() then
    if (p_diff -> 'panel_credits') is not null
       and jsonb_typeof(p_diff -> 'panel_credits') = 'number' then
      raise exception 'only_admin_or_caixa: panel_credits' using errcode = '42501';
    end if;
    if exists (
      select 1 from jsonb_array_elements(coalesce(p_diff -> 'upserts', '[]'::jsonb)) e
       where e ->> 'table' in ('users','products','sales','device_sales','receivables','commission_rules','expenses','cash_sessions','subscriptions')
      union all
      select 1 from jsonb_array_elements(coalesce(p_diff -> 'patches', '[]'::jsonb)) e
       where e ->> 'table' in ('users','products','sales','device_sales','receivables','commission_rules','expenses','cash_sessions','subscriptions','customers','notifications')
      union all
      select 1 from jsonb_array_elements(coalesce(p_diff -> 'deletes', '[]'::jsonb)) e
       where e ->> 'table' in ('users','products','sales','device_sales','receivables','commission_rules','expenses','cash_sessions','subscriptions','customers','notifications')
    ) then
      raise exception 'only_admin_or_caixa: tecnico' using errcode = '42501';
    end if;
    if exists (
      select 1 from jsonb_array_elements(coalesce(p_diff -> 'upserts', '[]'::jsonb)) e
       where e ->> 'table' = 'customers'
         and exists (select 1 from public.customers c where c.id = e -> 'row' ->> 'id')
      union all
      select 1 from jsonb_array_elements(coalesce(p_diff -> 'upserts', '[]'::jsonb)) e
       where e ->> 'table' = 'notifications'
         and exists (select 1 from public.notifications n where n.id = e -> 'row' ->> 'id')
    ) then
      raise exception 'only_admin_or_caixa: tecnico_edita' using errcode = '42501';
    end if;
  end if;

  perform set_config('pdv.current_diff_id', v_diff_id, true);
  perform set_config('pdv.internal_write', 'on', true);

  foreach v_table in array v_write_order loop
    for v_item in
      select e from jsonb_array_elements(coalesce(p_diff -> 'upserts', '[]'::jsonb)) e
       where e ->> 'table' = v_table
    loop
      perform private.apply_diff_upsert(v_table, v_item -> 'row', v_epoch);
      v_counts := jsonb_set(v_counts, '{upserts}',
        to_jsonb((v_counts ->> 'upserts')::int + 1));
      if v_table = 'order_photos' then
        v_photo_orders := v_photo_orders || (v_item -> 'row' ->> 'order_id');
      end if;
    end loop;
    for v_item in
      select e from jsonb_array_elements(coalesce(p_diff -> 'patches', '[]'::jsonb)) e
       where e ->> 'table' = v_table
    loop
      perform private.apply_diff_patch(
        v_table, v_item ->> 'id', v_item -> 'fields', v_epoch);
      v_counts := jsonb_set(v_counts, '{patches}',
        to_jsonb((v_counts ->> 'patches')::int + 1));
      if v_table = 'order_photos' then
        v_photo_orders := v_photo_orders || (v_item -> 'fields' ->> 'order_id');
      end if;
    end loop;
  end loop;
  -- Tabela fora da lista fechada em qualquer lista = diff inválido.
  if exists (
    select 1 from jsonb_array_elements(coalesce(p_diff -> 'upserts', '[]'::jsonb)) e
     where coalesce(e ->> 'table', '') <> all (v_write_order)
    union all
    select 1 from jsonb_array_elements(coalesce(p_diff -> 'patches', '[]'::jsonb)) e
     where coalesce(e ->> 'table', '') <> all (v_write_order)
    union all
    select 1 from jsonb_array_elements(coalesce(p_diff -> 'deletes', '[]'::jsonb)) e
     where coalesce(e ->> 'table', '') <> all (v_delete_order)
  ) then
    raise exception 'invalid_diff: tabela não permitida' using errcode = 'P0001';
  end if;

  -- Estoque: delta atômico; produto que sumiu é ignorado (como hoje).
  for v_item in
    select e from jsonb_array_elements(coalesce(p_diff -> 'stock_deltas', '[]'::jsonb)) e
  loop
    update public.products
       set stock = stock + (v_item ->> 'delta')::int
     where id = v_item ->> 'id' and data_epoch = v_epoch;
    v_counts := jsonb_set(v_counts, '{stockDeltas}',
      to_jsonb((v_counts ->> 'stockDeltas')::int + 1));
  end loop;

  if (p_diff -> 'settings') is not null
     and jsonb_typeof(p_diff -> 'settings') = 'object' then
    perform private.apply_diff_patch(
      'settings', '1', (p_diff -> 'settings') - 'id', v_epoch);
  end if;

  if (p_diff -> 'panel_credits') is not null
     and jsonb_typeof(p_diff -> 'panel_credits') = 'number' then
    update public.panel_credits
       set credits = greatest(0, (p_diff ->> 'panel_credits')::int),
           data_epoch = v_epoch
     where id = 1;
  end if;

  foreach v_table in array v_delete_order loop
    for v_item in
      select e from jsonb_array_elements(coalesce(p_diff -> 'deletes', '[]'::jsonb)) e
       where e ->> 'table' = v_table
    loop
      if v_table = 'order_photos' then
        select v_photo_orders || order_id into v_photo_orders
          from public.order_photos where id = v_item ->> 'id';
      end if;
      execute format('delete from public.%I where id = $1', v_table)
        using v_item ->> 'id';
      v_counts := jsonb_set(v_counts, '{deletes}',
        to_jsonb((v_counts ->> 'deletes')::int + 1));
    end loop;
  end loop;

  -- Foto mudou: toca a OS para delta/Realtime avisarem os outros
  -- aparelhos (a foto em si é buscada sob demanda, fora do Realtime).
  if cardinality(v_photo_orders) > 0 then
    update public.orders set updated_at = now()
     where id = any (select distinct unnest(v_photo_orders));
  end if;

  insert into private.applied_diffs (diff_id, user_id, data_epoch)
  values (v_diff_id, private.current_app_user_id(), v_epoch);

  -- Retenção oportunista (90 dias), em lotes pequenos.
  delete from public.sync_changes
   where seq in (select seq from public.sync_changes
                  where changed_at < now() - interval '90 days'
                  order by seq limit 5000);
  delete from private.applied_diffs
   where applied_at < now() - interval '90 days';

  return jsonb_build_object(
    'applied', true, 'duplicate', false,
    'dataEpoch', v_current_epoch, 'counts', v_counts);
end $$;

revoke all on function public.apply_diff(jsonb) from public, anon;
grant execute on function public.apply_diff(jsonb) to authenticated, service_role;

commit;
