-- Sequência única de OS com o SHOficina (pedido do Dhiego em
-- 02/01/2027): importou/sincronizou OS 10543, a próxima manual é
-- 10544. A reserva nunca devolve número menor ou igual ao maior
-- número já existente, mesmo que o contador esteja atrás.
create or replace function public.reserve_order_number(p_epoch int, p_floor int default null)
returns int
language plpgsql security definer
set search_path = ''
as $$
declare
  v_reserved int;
  v_maior int;
begin
  if not private.is_staff() then
    raise exception 'not_staff' using errcode = '42501';
  end if;
  if p_floor is not null and (p_floor < 1001 or p_floor > 100000000) then
    raise exception 'invalid_floor' using errcode = 'P0001';
  end if;
  select coalesce(max(number), 1000) into v_maior from public.orders;
  update public.counters
     set next_order_number = greatest(next_order_number, coalesce(p_floor, 1001), v_maior + 1, 1001) + 1
   where id = 1 and data_epoch = p_epoch
  returning next_order_number - 1 into v_reserved;
  if v_reserved is null then
    raise exception 'data_epoch_mismatch: recarregar os dados' using errcode = 'P0001';
  end if;
  return v_reserved;
end $$;
