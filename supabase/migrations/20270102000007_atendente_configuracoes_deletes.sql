-- PDV Kactu's — migração 20270102000007 (02/01/2027)
-- Pedidos do Dhiego analisando o login da atendente:
-- 1) Nas Configurações, a atendente não vê avisos, não muda
--    avisos/mensagens automáticas e não vê os Dados da loja
--    completos — só troca a própria senha (tela em roleAccess/App).
-- 2) Ideia 8 da análise de permissões: apagar registro inteiro
--    (venda, despesa, sessão de caixa, assinatura, cliente,
--    produto/peça, venda de aparelho, conta a receber e aviso)
--    passa a ser só do Dono, com trava no servidor.
--
-- O que NÃO fecha, para a loja continuar trabalhando:
-- - a fila de avisos continua funcionando por baixo no login da
--   atendente (criar aviso novo da OS/UniTV, reivindicar e marcar
--   enviado pelo envio automático do PC da loja, reparar telefone);
--   o que fecha é editar o texto/identidade do aviso, descartar e
--   apagar aviso;
-- - os dados operacionais da loja continuam carregando no aparelho
--   dela (cabeçalho da OS/cupom, modelo da mensagem que nasce com a
--   OS, impressora, fiscal) — igual ao técnico desde 31/12/2026;
--   o que fecha é GRAVAR configuração/mensagem automática/dados da
--   loja (settings já era só admin no apply_diff e na RLS; o trigger
--   abaixo fecha também qualquer caminho definer);
-- - criar/editar o que ela já edita pela tela e cancelar com
--   registro (ex.: conta a receber cancelada) continua igual;
--   remover item/foto em edição não é delete de registro inteiro
--   (order_photos e compatibilidades ficam fora da trava).
begin;

create or replace function private.is_caixa()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.users u
    join private.credentials c on c.user_id = u.id
    where u.id = private.current_app_user_id()
      and u.role = 'caixa'
      and (private.claim_app_role() is null or private.claim_app_role() = 'caixa')
      and u.active
      and c.hash is not null and c.salt is not null and not c.must_change_pin
      and (private.jwt_claims() ->> 'pdv_token_version' is null
           or c.token_version = (private.jwt_claims() ->> 'pdv_token_version')::int)
  )
$$;
revoke all on function private.is_caixa() from public, anon;
grant execute on function private.is_caixa() to authenticated, service_role;

-- Settings (dados da loja, modelos de mensagem automática, UniTV,
-- comissão, fiscal, enviador): gravar é só do Dono em qualquer
-- caminho. Sem usuário do app na sessão (service_role/migração/
-- backup), passa — quem barra é o login da equipe não-admin.
create or replace function private.guard_settings_write()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if private.is_staff() and not private.is_admin() then
    raise exception 'only_admin: settings' using errcode = '42501';
  end if;
  return coalesce(new, old);
end $$;

drop trigger if exists settings_write_admin_only on public.settings;
create trigger settings_write_admin_only
  before insert or update or delete on public.settings
  for each row execute function private.guard_settings_write();

-- Aviso: atendente não edita texto/identidade nem descarta.
-- Operacional continua: status pendente -> enviado, sent_*,
-- auto_error, claim_* (envio automático) e phone (reparo do sync).
create or replace function private.guard_notification_edit()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if private.is_caixa() then
    if new.message is distinct from old.message
       or new.title is distinct from old.title
       or new.kind is distinct from old.kind
       or new.order_id is distinct from old.order_id
       or new.order_number is distinct from old.order_number
       or new.subscription_id is distinct from old.subscription_id
       or new.unitv_stage is distinct from old.unitv_stage
       or new.cycle_expires_at is distinct from old.cycle_expires_at
       or new.reminder_type is distinct from old.reminder_type
       or new.receivable_id is distinct from old.receivable_id
       or new.installment_id is distinct from old.installment_id
       or (new.status = 'descartado' and old.status is distinct from 'descartado')
    then
      raise exception 'only_admin: editar/descartar aviso' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists notifications_edit_admin_only on public.notifications;
create trigger notifications_edit_admin_only
  before update on public.notifications
  for each row execute function private.guard_notification_edit();

-- Delete de registro inteiro: só Dono. Trigger porque o apply_diff
-- é security definer e a RLS sozinha não barra esse caminho; a RLS
-- de delete também fecha para o caminho direto.
create or replace function private.guard_delete_admin_only()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if private.is_staff() and not private.is_admin() then
    raise exception 'only_admin: excluir registro' using errcode = '42501';
  end if;
  return old;
end $$;

do $$
declare t text;
begin
  foreach t in array array[
    'sales','expenses','cash_sessions','subscriptions','customers',
    'products','device_sales','receivables','notifications'
  ] loop
    execute format('drop trigger if exists delete_admin_only on public.%I', t);
    execute format(
      'create trigger delete_admin_only before delete on public.%I '
      'for each row execute function private.guard_delete_admin_only()', t);
    execute format('drop policy if exists staff_delete on public.%I', t);
    execute format('drop policy if exists admin_caixa_delete on public.%I', t);
    execute format('drop policy if exists admin_delete on public.%I', t);
    execute format(
      'create policy admin_delete on public.%I for delete to authenticated '
      'using ((select private.is_admin()))', t);
  end loop;
end $$;

commit;
