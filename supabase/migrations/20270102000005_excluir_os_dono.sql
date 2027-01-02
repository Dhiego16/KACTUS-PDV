-- PDV Kactu's — migração 20270102000005: excluir OS só o Dono
-- (02/01/2027, pedido do Dhiego). Botão "Excluir OS" dentro da OS
-- aberta, só para o Dono, com confirmação. O servidor bloqueia
-- atendente/técnico (RLS + gatilho, porque o apply_diff é security
-- definer e a RLS sozinha não barra esse caminho) e bloqueia a
-- exclusão quando há vínculo: venda ligada, conta a receber ligada
-- ou nota fiscal (rascunho ou emitida). Aviso pendente da OS é
-- descartado pelo próprio PDV no mesmo diff; foto some por cascata.
-- O contador de numeração não abaixa. A exclusão fica na auditoria.
begin;

-- RLS: apagar OS direto na tabela é só do Dono.
drop policy if exists staff_delete on public.orders;
drop policy if exists admin_caixa_delete on public.orders;
drop policy if exists admin_delete on public.orders;
create policy admin_delete on public.orders
  for delete to authenticated using ((select private.is_admin()));

-- Gatilho: vale também para o apply_diff (security definer).
create or replace function private.guard_order_delete()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  -- Limpeza total da loja e manutenção interna rodam como admin ou
  -- sem usuário do app (service_role/SQL direto do dono): o bloqueio
  -- de papel é para atendente/técnico logados no PDV.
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
  return old;
end $$;
revoke all on function private.guard_order_delete() from public, anon, authenticated;

drop trigger if exists trg_guard_order_delete on public.orders;
create trigger trg_guard_order_delete
  before delete on public.orders
  for each row execute function private.guard_order_delete();

commit;
