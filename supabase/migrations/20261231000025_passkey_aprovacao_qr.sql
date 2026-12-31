-- Confirmação do Dono por QR próprio do PDV (31/12/2026).
-- No programa instalado (Electron/Windows) a janela do Windows não
-- alcança a chave que só existe no iPhone (o QR híbrido é do Chrome,
-- não do Electron) e dá "Algo deu errado". Fluxo novo, sem afrouxar:
-- PIN certo no PC gera aprovação curta (3 min, uso único); o QR abre
-- o PDV no iPhone, onde o Face ID confirma; só então o PC recebe a
-- sessão + aparelho confiável. Só o sha256 do segredo fica no banco.
create table if not exists private.passkey_approvals (
  id uuid primary key default gen_random_uuid(),
  user_id text not null references public.users (id) on delete cascade,
  secret_hash text not null,
  expires_at timestamptz not null,
  approved_at timestamptz,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists passkey_approvals_user_idx
  on private.passkey_approvals (user_id, created_at desc);
alter table private.passkey_approvals enable row level security;
revoke all on private.passkey_approvals from public, anon, authenticated;

create or replace function public.auth_create_passkey_approval(
  p_user_id text, p_secret_hash text, p_expires_at timestamptz
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare v_id uuid;
begin
  -- Limpa aprovações velhas do usuário (higiene, sem acumular).
  delete from private.passkey_approvals
   where user_id = p_user_id and expires_at < now() - interval '1 day';
  insert into private.passkey_approvals (user_id, secret_hash, expires_at)
  values (p_user_id, p_secret_hash, p_expires_at)
  returning id into v_id;
  return v_id;
end $$;

-- iPhone confirmou com Face ID: aprova só se segredo confere, é do
-- mesmo usuário, não expirou e ainda não foi aprovada/consumida.
create or replace function public.auth_approve_passkey_approval(
  p_id uuid, p_secret_hash text, p_user_id text
) returns boolean
language plpgsql security definer set search_path = ''
as $$
declare v_ok boolean;
begin
  update private.passkey_approvals
     set approved_at = now()
   where id = p_id and secret_hash = p_secret_hash and user_id = p_user_id
     and approved_at is null and consumed_at is null and expires_at > now()
  returning true into v_ok;
  return coalesce(v_ok, false);
end $$;

create or replace function public.auth_passkey_approval_status(
  p_id uuid, p_user_id text
) returns text
language sql security definer set search_path = ''
as $$
  select case
    when consumed_at is not null then 'consumed'
    when expires_at <= now() then 'expired'
    when approved_at is not null then 'approved'
    else 'pending' end
  from private.passkey_approvals
  where id = p_id and user_id = p_user_id
$$;

-- PC coleta a sessão uma única vez (consumo atômico).
create or replace function public.auth_consume_passkey_approval(
  p_id uuid, p_user_id text
) returns boolean
language plpgsql security definer set search_path = ''
as $$
declare v_ok boolean;
begin
  update private.passkey_approvals
     set consumed_at = now()
   where id = p_id and user_id = p_user_id
     and approved_at is not null and consumed_at is null and expires_at > now()
  returning true into v_ok;
  return coalesce(v_ok, false);
end $$;

revoke all on function
  public.auth_create_passkey_approval(text, text, timestamptz),
  public.auth_approve_passkey_approval(uuid, text, text),
  public.auth_passkey_approval_status(uuid, text),
  public.auth_consume_passkey_approval(uuid, text)
  from public, anon, authenticated;
grant execute on function
  public.auth_create_passkey_approval(text, text, timestamptz),
  public.auth_approve_passkey_approval(uuid, text, text),
  public.auth_passkey_approval_status(uuid, text),
  public.auth_consume_passkey_approval(uuid, text)
  to service_role;
