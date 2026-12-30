-- =====================================================================
-- PDV Kactu's — migração 002: venda de aparelhos (device_sales)
-- 30/12/2026, desenho aprovado pelo dono. Base: schema-supabase.sql
-- (migração 001 já aplicada em produção, projeto kactus-pdv).
--
-- O que entra, no padrão das outras coleções:
-- - tabela public.device_sales (coleção local `deviceSales`), com
--   data_epoch + guard_epoch, trg_touch, trg_sync_change (delta/
--   tombstone), Realtime (replica identity full + publicação) e
--   imutáveis id/number/created_at;
-- - IMEI único entre vendas de aparelho: coluna gerada imei_digits
--   (só dígitos) + índice único parcial (IMEI vazio não trava);
--   duplicado = erro 23505 nomeando device_sales_imei_digits_uidx,
--   que o cliente traduz em mensagem honesta (cloudSync.ts);
-- - papéis: equipe lê; só admin/caixa escreve/apaga (técnico só lê) —
--   mais restrito que o padrão staff-escreve-tudo das outras tabelas,
--   a pedido do desenho. Como o apply_diff é security definer (RLS
--   não barra), a mesma conferência entra dentro dele;
-- - contador next_device_sale_number em counters (começa em 1) +
--   RPC reserve_device_sale_number, no padrão reserve_sale_number
--   (só admin/caixa reserva);
-- - apply_diff aceitando device_sales (ordem de FK: depois de sales
--   na escrita, antes de sales no delete) e reset_shop_data apagando
--   device_sales e zerando o contador (é registro de venda).
-- Idempotente: pode re-rodar sem quebrar (if not exists / drop policy
-- if exists / create or replace).
-- =====================================================================

-- Helper de papel admin/caixa (mesma régua de is_admin/is_staff:
-- claim confere com a linha atual + token_version; fallback Realtime
-- pelo sub, como nos outros helpers).
create or replace function private.is_admin_or_caixa()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.users u
    join private.credentials c on c.user_id = u.id
    where u.id = private.current_app_user_id()
      and u.role in ('admin', 'caixa')
      and (private.claim_app_role() is null
           or private.claim_app_role() = u.role)
      and u.active
      and (private.jwt_claims() ->> 'pdv_token_version' is null
           or c.token_version = (private.jwt_claims() ->> 'pdv_token_version')::int)
  )
$$;

revoke all on function private.is_admin_or_caixa() from public, anon;
grant execute on function private.is_admin_or_caixa()
  to authenticated, service_role;

-- Contador da venda de aparelho (começa em 1).
alter table public.counters
  add column if not exists next_device_sale_number int not null default 1;
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'counters_next_device_sale_number_check'
  ) then
    alter table public.counters
      add constraint counters_next_device_sale_number_check
      check (next_device_sale_number >= 1);
  end if;
end $$;

-- Venda de aparelho: registro próprio + Sale normal no caixa
-- (sale_id aponta para ela). Nome/telefone/CPF copiados do comprador
-- para o documento A4 não depender do cadastro.
create table if not exists public.device_sales (
  id              text primary key,
  number          int not null,
  customer_id     text references public.customers (id) on delete set null,
  customer_name   text not null default '',
  customer_phone  text not null default '',
  customer_cpf    text, -- opcional; só sai no documento impresso
  device_brand    text not null default '',
  device_model    text not null default '',
  imei            text not null default '',
  imei_digits     text generated always as (regexp_replace(imei, '\D', '', 'g')) stored,
  condition       text not null default 'novo'
                  check (condition in ('novo', 'seminovo')),
  price           numeric(12,2) not null default 0 check (price >= 0),
  payment_method  text not null default '',
  warranty_months int not null default 3 check (warranty_months between 0 and 120),
  cashier         text not null default '',
  sale_id         text references public.sales (id) on delete set null,
  data_epoch      int not null default 0 check (data_epoch >= 0),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create unique index if not exists device_sales_number_uidx
  on public.device_sales (number);
-- IMEI único (só dígitos): o mesmo aparelho não vende duas vezes.
-- Parcial: registro sem IMEI (legado/importação) não trava os outros.
create unique index if not exists device_sales_imei_digits_uidx
  on public.device_sales (imei_digits) where imei_digits <> '';
create index if not exists device_sales_created_idx
  on public.device_sales (created_at desc);
create index if not exists device_sales_customer_idx
  on public.device_sales (customer_id);

-- Triggers no padrão: updated_at, trava de geração, delta, imutáveis.
drop trigger if exists trg_touch on public.device_sales;
create trigger trg_touch before update on public.device_sales
  for each row execute function private.touch_updated_at();
drop trigger if exists trg_guard_epoch on public.device_sales;
create trigger trg_guard_epoch before insert or update or delete
  on public.device_sales
  for each row execute function private.guard_epoch();
drop trigger if exists trg_sync_change on public.device_sales;
create trigger trg_sync_change after insert or update or delete
  on public.device_sales
  for each row execute function private.record_sync_change();
drop trigger if exists trg_immutable on public.device_sales;
create trigger trg_immutable before update on public.device_sales
  for each row execute function private.protect_immutable('id','number','created_at');

-- RLS: equipe lê; só admin/caixa escreve/apaga (técnico só lê).
alter table public.device_sales enable row level security;
revoke all on public.device_sales from public, anon, authenticated;
grant select, insert, update, delete on public.device_sales to authenticated;
drop policy if exists staff_select on public.device_sales;
drop policy if exists admin_caixa_insert on public.device_sales;
drop policy if exists admin_caixa_update on public.device_sales;
drop policy if exists admin_caixa_delete on public.device_sales;
create policy staff_select on public.device_sales for select to authenticated
  using ((select private.is_staff()));
create policy admin_caixa_insert on public.device_sales for insert to authenticated
  with check ((select private.is_admin_or_caixa()));
create policy admin_caixa_update on public.device_sales for update to authenticated
  using ((select private.is_admin_or_caixa()))
  with check ((select private.is_admin_or_caixa()));
create policy admin_caixa_delete on public.device_sales for delete to authenticated
  using ((select private.is_admin_or_caixa()));

-- Realtime, como as outras tabelas da loja.
alter table public.device_sales replica identity full;
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public'
      and tablename = 'device_sales'
  ) then
    alter publication supabase_realtime add table public.device_sales;
  end if;
end $$;

-- Reserva atômica do número da venda de aparelho (padrão
-- reserve_sale_number; só admin/caixa, que é quem vende).
create or replace function public.reserve_device_sale_number(p_epoch int, p_floor int default null)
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
  if p_floor is not null and (p_floor < 1 or p_floor > 100000000) then
    raise exception 'invalid_floor' using errcode = 'P0001';
  end if;
  update public.counters
     set next_device_sale_number = greatest(next_device_sale_number, coalesce(p_floor, 1), 1) + 1
   where id = 1 and data_epoch = p_epoch
  returning next_device_sale_number - 1 into v_reserved;
  if v_reserved is null then
    raise exception 'data_epoch_mismatch: recarregar os dados' using errcode = 'P0001';
  end if;
  return v_reserved;
end $$;

revoke all on function public.reserve_device_sale_number(int, int)
  from public, anon;
grant execute on function public.reserve_device_sale_number(int, int)
  to authenticated, service_role;

-- Limpeza total: apaga device_sales e zera o contador (função
-- inteira, igual à de produção + essas duas mudanças).
create or replace function public.reset_shop_data(p_confirm text)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_epoch int;
  v_deleted jsonb := '{}'::jsonb;
  v_count int;
  t text;
begin
  if not private.is_admin() then
    raise exception 'only_admin' using errcode = '42501';
  end if;
  if p_confirm is distinct from 'APAGAR_TODOS_OS_DADOS' then
    raise exception 'invalid_confirmation' using errcode = 'P0001';
  end if;

  perform set_config('pdv.bypass_epoch', 'on', true);

  -- Cerca primeiro: época nova + contadores zerados. O UPDATE trava a
  -- linha de counters e espera escritas em andamento (guard_epoch pega
  -- FOR SHARE); escrita nova com header antigo é recusada depois.
  update public.counters
     set data_epoch = data_epoch + 1,
         next_order_number = 1001,
         next_sale_number = 5001,
         next_device_sale_number = 1,
         reset_at = now(),
         reset_by = private.current_app_user_id()
   where id = 1
  returning data_epoch into v_epoch;
  if v_epoch is null then
    raise exception 'counters_missing' using errcode = 'P0001';
  end if;

  foreach t in array array[
    'notifications','device_sales','sales','orders','expenses','cash_sessions',
    'subscriptions','products','customers'
  ] loop
    execute format('delete from public.%I where true', t); -- where true: pg_safeupdate
    get diagnostics v_count = row_count;
    v_deleted := v_deleted || jsonb_build_object(t, v_count);
  end loop;
  -- order_photos sai por cascade de orders.

  delete from public.whatsapp_heartbeat where id = 1;
  insert into public.whatsapp_heartbeat (id) values (1);

  update public.compatibilities set data_epoch = v_epoch where true;
  update public.panel_credits set credits = 0, data_epoch = v_epoch where id = 1;

  insert into private.audit_log (actor_user_id, action, detail)
  values (private.current_app_user_id(), 'reset_shop_data',
          jsonb_build_object('data_epoch', v_epoch, 'deleted', v_deleted));

  return jsonb_build_object(
    'ok', true,
    'dataEpoch', v_epoch,
    'nextOrderNumber', 1001,
    'nextSaleNumber', 5001,
    'nextDeviceSaleNumber', 1,
    'deleted', v_deleted
  );
end $$;

revoke all on function public.reset_shop_data(text) from public, anon;
grant execute on function public.reset_shop_data(text) to authenticated, service_role;

-- apply_diff aceitando device_sales + trava de papel (função inteira,
-- igual à de produção + ordem de FK e conferência admin/caixa).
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
    'orders','order_photos','sales','device_sales','expenses','cash_sessions',
    'notifications'];
  v_delete_order text[] := array[
    'order_photos','notifications','device_sales','sales','expenses','cash_sessions',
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
       where e ->> 'table' = 'users'
      union all
      select 1 from jsonb_array_elements(coalesce(p_diff -> 'patches', '[]'::jsonb)) e
       where e ->> 'table' = 'users'
      union all
      select 1 from jsonb_array_elements(coalesce(p_diff -> 'deletes', '[]'::jsonb)) e
       where e ->> 'table' = 'users'
    ) then
      raise exception 'only_admin: users' using errcode = '42501';
    end if;
  end if;

  -- device_sales: só admin/caixa escreve (técnico só lê). O apply_diff
  -- é security definer, então a RLS não barra — a conferência é aqui,
  -- igual à de users/settings acima.
  if not private.is_admin_or_caixa() then
    if exists (
      select 1 from jsonb_array_elements(coalesce(p_diff -> 'upserts', '[]'::jsonb)) e
       where e ->> 'table' = 'device_sales'
      union all
      select 1 from jsonb_array_elements(coalesce(p_diff -> 'patches', '[]'::jsonb)) e
       where e ->> 'table' = 'device_sales'
      union all
      select 1 from jsonb_array_elements(coalesce(p_diff -> 'deletes', '[]'::jsonb)) e
       where e ->> 'table' = 'device_sales'
    ) then
      raise exception 'only_admin_or_caixa: device_sales' using errcode = '42501';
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
