-- PDV Kactu's — migração 20270102000006: número de OS excluída é
-- reaproveitado (02/01/2027, correção do Dhiego por voz: ele exclui
-- pelo PDV e a próxima OS manual criada pega esse número; nada de
-- ajustar contador na mão pelo Supabase).
--
-- Como funciona, tudo no servidor (vale entre aparelhos e mesmo se a
-- exclusão foi feita num cliente antigo e só sincronizou depois):
--   1. Excluir OS pelo botão (só Dono, travas da 000005) joga o
--      número numa fila de números livres, na ordem de liberação.
--   2. reserve_order_number consome o primeiro número livre da fila
--      (reserva atômica: trava a linha do contador, dois aparelhos
--      nunca pegam o mesmo). Sem número livre, segue a sequência
--      normal: maior existente/contador, incluindo SHOficina.
--   3. OS que entra com número que está na fila (importação/
--      sincronização do SHOficina, ou criação offline que usou o
--      número) tira o número da fila no insert — sem duplicar.
--   4. Exclusão que já tinha sincronizado antes desta migração entra
--      na fila pela auditoria (order_deleted sem OS com o número) —
--      é o buraco no topo, ex.: excluiu a 10544, contador 10545,
--      maior existente 10543: a próxima manual sai 10544.
-- O contador não abaixa e não é mexido na mão: quem manda é a fila.
begin;

create table if not exists private.free_order_numbers (
  seq         bigint generated always as identity primary key,
  number      int not null check (number >= 1001),
  data_epoch  int not null check (data_epoch >= 0),
  released_by text,
  released_at timestamptz not null default now(),
  unique (data_epoch, number)
);
revoke all on private.free_order_numbers from public, anon, authenticated;

-- Semente pela auditoria: exclusão do Dono que sincronizou antes
-- desta fila existir. Número que voltou a existir (SHOficina trouxe
-- de volta) não entra. Ordem de liberação = ordem da auditoria.
insert into private.free_order_numbers (number, data_epoch, released_by, released_at)
select numero, epoca, actor, quando
  from (
    select distinct on ((a.detail ->> 'number')::int)
           (a.detail ->> 'number')::int as numero,
           (select c.data_epoch from public.counters c where c.id = 1) as epoca,
           a.actor_user_id as actor,
           a.created_at as quando
      from private.audit_log a
     where a.action = 'order_deleted'
       and a.detail ->> 'number' ~ '^[0-9]+$'
       and (a.detail ->> 'number')::int >= 1001
       and not exists (
         select 1 from public.orders o
          where o.number = (a.detail ->> 'number')::int
       )
     order by (a.detail ->> 'number')::int, a.created_at desc
  ) semente
 order by quando
on conflict (data_epoch, number) do nothing;

-- Excluir pelo botão libera o número. Limpeza total/manutenção sem
-- usuário do app (service_role/SQL direto) NÃO libera: a regra é da
-- exclusão do Dono no PDV. As travas (só Dono, venda/conta/nota) e a
-- auditoria são as da migração 000005, mantidas aqui.
create or replace function private.guard_order_delete()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if private.current_app_user_id() is not null and not private.is_admin() then
    raise exception 'only_admin: excluir OS é só do Dono' using errcode = '42501';
  end if;
  if exists (
    select 1 from public.sales s
     where s.order_id = old.id or old.id = any (coalesce(s.order_ids, '{}'))
        or s.items @> jsonb_build_array(jsonb_build_object('orderId', old.id))
  ) then
    raise exception 'order_delete_blocked: OS ligada a venda' using errcode = 'P0001';
  end if;
  if exists (
    select 1 from public.receivables r
     where r.source_type = 'os' and r.source_id = old.id and r.status <> 'cancelada'
  ) then
    raise exception 'order_delete_blocked: OS com conta a receber ligada' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.nfse_invoices n where n.order_id = old.id) then
    raise exception 'order_delete_blocked: OS com nota fiscal ligada' using errcode = 'P0001';
  end if;
  insert into private.audit_log (actor_user_id, action, detail)
  values (
    private.current_app_user_id(),
    'order_deleted',
    jsonb_build_object(
      'order_id', old.id,
      'number', old.number,
      'customer_id', old.customer_id,
      'legacy_id', old.legacy_id
    )
  );
  if private.is_admin() then
    insert into private.free_order_numbers (number, data_epoch, released_by)
    values (old.number, old.data_epoch, private.current_app_user_id())
    on conflict (data_epoch, number) do nothing;
  end if;
  return old;
end $$;
revoke all on function private.guard_order_delete() from public, anon, authenticated;

-- OS que entra ocupando um número livre tira ele da fila (SHOficina
-- importou/sincronizou com esse número, ou aparelho offline criou
-- com ele): a próxima manual não pode pegar número já em uso.
create or replace function private.consume_free_order_number()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  delete from private.free_order_numbers
   where number = new.number and data_epoch = new.data_epoch;
  return new;
end $$;
revoke all on function private.consume_free_order_number() from public, anon, authenticated;

drop trigger if exists trg_consume_free_order_number on public.orders;
create trigger trg_consume_free_order_number
  after insert on public.orders
  for each row execute function private.consume_free_order_number();

-- Reserva: primeiro número livre da fila (ordem de liberação), senão
-- sequência normal. A linha do contador é travada (for update) para
-- serializar reservas de aparelhos diferentes — ninguém pega o
-- mesmo número livre, e o contador só anda na sequência normal.
create or replace function public.reserve_order_number(p_epoch int, p_floor int default null)
returns int
language plpgsql security definer
set search_path = ''
as $$
declare
  v_counter int;
  v_reserved int;
  v_maior int;
begin
  if not private.is_staff() then
    raise exception 'not_staff' using errcode = '42501';
  end if;
  if p_floor is not null and (p_floor < 1001 or p_floor > 100000000) then
    raise exception 'invalid_floor' using errcode = 'P0001';
  end if;
  select next_order_number into v_counter
    from public.counters
   where id = 1 and data_epoch = p_epoch
   for update;
  if v_counter is null then
    raise exception 'data_epoch_mismatch: recarregar os dados' using errcode = 'P0001';
  end if;

  -- Fila de geração antiga (limpeza total) não vaza para a nova.
  delete from private.free_order_numbers where data_epoch < p_epoch;
  -- Número livre que voltou a existir por fora do insert (defesa
  -- extra além do gatilho) sai da fila antes de ser entregue.
  delete from private.free_order_numbers f
   where f.data_epoch = p_epoch
     and exists (select 1 from public.orders o where o.number = f.number);

  delete from private.free_order_numbers
   where seq = (
     select seq from private.free_order_numbers
      where data_epoch = p_epoch
      order by seq asc
      limit 1
   )
  returning number into v_reserved;
  if v_reserved is not null then
    return v_reserved;
  end if;

  select coalesce(max(number), 1000) into v_maior from public.orders;
  v_reserved := greatest(v_counter, coalesce(p_floor, 1001), v_maior + 1, 1001);
  update public.counters
     set next_order_number = v_reserved + 1
   where id = 1;
  return v_reserved;
end $$;
revoke all on function public.reserve_order_number(int, int) from public, anon;
grant execute on function public.reserve_order_number(int, int) to authenticated, service_role;

commit;
