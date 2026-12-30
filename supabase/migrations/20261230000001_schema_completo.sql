-- Versionado no repo em 30/12/2026 (auditoria banco/regras), conferido
-- objeto a objeto contra o banco real (projeto kactus-pdv, sa-east-1):
-- tabelas/colunas, RLS/policies, triggers, RPCs (corpo idêntico,
-- incluindo reset_shop_data na 002) e grants. Correção em relação ao
-- arquivo de trabalho original: a primeira definição do helper era
-- private.current_app_user_id() duplicada e faltava
-- private.claim_app_user_id() (que existe em produção e é chamada
-- pela segunda definição) — sem isso o arquivo não reproduzia o banco.
-- Firestore: rollback FECHADO por decisão do dono em 30/12/2026;
-- Supabase é o único backend. Ver supabase/README.md.
--
-- =====================================================================
-- PDV Kactu's — schema Supabase/Postgres (migração Firestore -> Supabase)
-- Desenho de 30/12/2026. SQL original, baseado no modelo de dados atual
-- (src/types.ts, src/cloudSync.ts, api/*.ts, firestore.rules).
--
-- COMO APLICAR (quando o projeto existir): rodar este arquivo inteiro
-- uma vez no SQL Editor do Supabase ou via psql no pooler, como postgres.
-- É idempotente o bastante para re-rodar (create if not exists /
-- drop policy if exists / on conflict do nothing nos seeds), mas NÃO é
-- um sistema de migrations: mudanças futuras devem virar arquivos novos.
--
-- DECISÕES CENTRAIS
-- 1. IDs de texto preservados (id = id atual da entidade, inclusive
--    legados do SHOficina em legacy_id único). Nada de remapear relações.
-- 2. Autenticação própria: PIN verificado no servidor (Vercel) contra
--    hash scrypt em private.credentials; o servidor emite JWT HS256
--    assinado com o JWT secret do projeto Supabase, aceito por
--    PostgREST/Realtime. Claims: sub = users.auth_uuid (uuid),
--    aud = 'authenticated', role = 'authenticated' (OBRIGATÓRIO: o
--    PostgREST faz SET ROLE com a claim role — papel da loja NUNCA vai
--    nela), app_user_id = users.id, app_role = admin|caixa|tecnico,
--    pdv_token_version = private.credentials.token_version.
-- 3. RLS em tudo, espelhando firestore.rules, com reforços:
--    - is_staff()/is_admin() conferem claim E linha atual em users +
--      token_version: excluir/rebaixar usuário ou trocar o PIN revoga
--      o acesso na hora, sem esperar o JWT expirar.
--    - counters sem escrita direta: número de OS/venda só via RPC.
--    - época (data_epoch): toda escrita de cliente em tabela de dados
--      exige header x-pdv-epoch igual à geração atual E data_epoch da
--      linha igual à geração atual (trigger guard_epoch). Fila offline
--      de antes da limpeza total é recusada, como hoje.
-- 4. Schema private NÃO exposto no PostgREST (exposed schemas = só
--    public): credenciais, refresh tokens, rate limit e auditoria só
--    são alcançados por RPCs security definer liberadas apenas para
--    service_role (funções da Vercel). Service role nunca vai ao cliente.
-- 5. Fotos da OS em tabela própria (order_photos), fora do Realtime:
--    data_url pesado não entra na lista de OS nem no payload ao vivo.
--    Busca sob demanda ao abrir a OS. Teto de 4 por OS (trigger).
-- 6. Dinheiro em numeric(12,2); arrays aninhados (parts/items) em jsonb
--    para preservar o diff por campo do cliente atual; estoque continua
--    com delta atômico via RPC adjust_stock.
-- =====================================================================

create extension if not exists pg_trgm;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to authenticated, service_role;
-- authenticated só precisa de USAGE para as policies chamarem os helpers
-- private.is_staff()/is_admin(); nenhuma tabela private tem grant para ele.

-- ---------------------------------------------------------------------
-- Tabelas públicas (expostas via PostgREST, sempre com RLS)
-- ---------------------------------------------------------------------

-- Equipe. Sem coluna de PIN em nenhum caminho (como hoje).
create table if not exists public.users (
  id         text primary key,
  auth_uuid  uuid not null unique default gen_random_uuid(), -- vai no sub do JWT
  name       text not null check (btrim(name) <> ''),
  role       text not null check (role in ('admin', 'caixa', 'tecnico')),
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists users_name_lower_uidx
  on public.users (lower(btrim(name)));

-- Configurações da loja (singleton id=1; meta/settings de hoje).
-- Leitura: equipe. Escrita: só admin (igual firestore.rules).
create table if not exists public.settings (
  id                 int primary key check (id = 1),
  shop_name          text not null default '',
  address            text not null default '',
  phone              text not null default '',
  cnpj               text,
  warranty_months    int not null default 3 check (warranty_months between 0 and 120),
  commission_percent numeric(5,2) not null default 0 check (commission_percent between 0 and 100),
  unitv_whatsapp_auto boolean not null default true,
  printer_os         text,
  printer_cupom      text,
  whatsapp_enviador_id    text,
  whatsapp_enviador_nome  text,
  whatsapp_enviador_desde timestamptz,
  templates          jsonb not null default '{}'::jsonb check (jsonb_typeof(templates) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Contadores + geração dos dados (singleton id=1; meta/counters de hoje).
-- Cliente só LÊ. Reserva de número e limpeza total são RPCs definer.
create table if not exists public.counters (
  id                int primary key check (id = 1),
  next_order_number int not null default 1001 check (next_order_number >= 1001),
  next_sale_number  int not null default 5001 check (next_sale_number >= 5001),
  data_epoch        int not null default 0 check (data_epoch >= 0),
  reset_at          timestamptz,
  reset_by          text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Créditos do painel UniTV (singleton id=1; meta/panelCredits de hoje).
create table if not exists public.panel_credits (
  id         int primary key check (id = 1),
  credits    int not null default 0 check (credits >= 0),
  data_epoch int not null default 0 check (data_epoch >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.customers (
  id                text primary key,
  name              text not null default '',
  phone             text not null default '',
  phone_digits      text generated always as (regexp_replace(phone, '\D', '', 'g')) stored,
  cpf               text, -- opcional; só sai na OS A4 impressa
  last_contacted_at timestamptz,
  legacy_id         text,
  data_epoch        int not null default 0 check (data_epoch >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists customers_legacy_uidx
  on public.customers (legacy_id) where legacy_id is not null;
create index if not exists customers_phone_digits_idx on public.customers (phone_digits);
create index if not exists customers_name_trgm_idx
  on public.customers using gin (name gin_trgm_ops);

create table if not exists public.products (
  id         text primary key,
  name       text not null default '',
  category   text not null default 'peca' check (category in ('peca', 'acessorio')),
  cost       numeric(12,2) not null default 0 check (cost >= 0),
  price      numeric(12,2) not null default 0 check (price >= 0),
  stock      int not null default 0, -- pode ficar negativo (venda sem estoque), como hoje
  min_stock  int not null default 0 check (min_stock >= 0),
  barcode    text,
  legacy_id  text,
  data_epoch int not null default 0 check (data_epoch >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists products_legacy_uidx
  on public.products (legacy_id) where legacy_id is not null;
create index if not exists products_barcode_idx
  on public.products (barcode) where barcode is not null and barcode <> '';

-- Ordens de serviço. parts em jsonb ([{productId,name,price,qty}]),
-- fotos fora daqui (order_photos). expected_date preserva o formato
-- atual sem fuso: 'YYYY-MM-DD' ou 'YYYY-MM-DDTHH:mm' (ou '' ).
create table if not exists public.orders (
  id              text primary key,
  number          int not null,
  customer_id     text references public.customers (id) on delete set null,
  technician_id   text references public.users (id) on delete set null,
  device_brand    text not null default '',
  device_model    text not null default '',
  imei            text not null default '',
  device_password text not null default '', -- nunca na consulta pública
  defect          text not null default '',
  diagnosis       text not null default '',
  service_done    text not null default '',
  priority        text not null default 'Normal'
                  check (priority in ('Baixa', 'Normal', 'Alta', 'Urgente')),
  status          text not null default 'Recebido'
                  check (status in ('Recebido', 'Em análise', 'Aguard. aprovação',
                                    'Em reparo', 'Pronto', 'Entregue')),
  expected_date   text not null default ''
                  check (expected_date = '' or expected_date ~ '^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$'),
  labor_cost      numeric(12,2) not null default 0 check (labor_cost >= 0), -- legado, soma no total
  discount        numeric(12,2) not null default 0 check (discount >= 0),
  parts           jsonb not null default '[]'::jsonb check (jsonb_typeof(parts) = 'array'),
  paid            boolean not null default false,
  payment_method  text not null default '',
  internal_notes  text not null default '', -- nunca na consulta pública
  delivered_at    timestamptz,
  legacy_id       text,
  legacy_number   int,
  data_epoch      int not null default 0 check (data_epoch >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Número de OS único: a consulta pública e a reserva atômica dependem
-- disso. MIGRAÇÃO: conferir duplicados no Firestore antes de aplicar;
-- se houver número repetido (importação), resolver antes — o índice
-- falha de propósito em vez de deixar a consulta pública ambígua.
create unique index if not exists orders_number_uidx on public.orders (number);
create unique index if not exists orders_legacy_uidx
  on public.orders (legacy_id) where legacy_id is not null;
create index if not exists orders_customer_idx on public.orders (customer_id);
create index if not exists orders_status_created_idx
  on public.orders (status, created_at desc);

-- Fotos do aparelho na entrada (máx. 4/OS). Fora do Realtime de
-- propósito: data_url é pesado. Só equipe logada lê (RLS de staff);
-- nunca consulta pública/WhatsApp. Evolução futura: bucket privado do
-- Storage + URL assinada, quando o volume pedir.
create table if not exists public.order_photos (
  id         text primary key,
  order_id   text not null references public.orders (id) on delete cascade,
  data_url   text not null check (data_url like 'data:image/%' and length(data_url) <= 3000000),
  position   int not null default 0,
  data_epoch int not null default 0 check (data_epoch >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists order_photos_order_idx
  on public.order_photos (order_id, position, created_at);

create table if not exists public.sales (
  id             text primary key,
  number         int not null,
  items          jsonb not null default '[]'::jsonb check (jsonb_typeof(items) = 'array'),
  subtotal       numeric(12,2) not null default 0 check (subtotal >= 0),
  discount       numeric(12,2) not null default 0 check (discount >= 0),
  total          numeric(12,2) not null default 0 check (total >= 0),
  payment_method text not null default '',
  change_amount  numeric(12,2) not null default 0 check (change_amount >= 0),
  order_id       text references public.orders (id) on delete set null, -- primeira OS cobrada
  order_ids      text[] not null default '{}', -- todas as OS cobradas, na ordem do carrinho
  customer_id    text references public.customers (id) on delete set null,
  cashier        text not null default '',
  data_epoch     int not null default 0 check (data_epoch >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists sales_number_uidx on public.sales (number);
create index if not exists sales_created_idx on public.sales (created_at desc);
create index if not exists sales_customer_idx on public.sales (customer_id);

create table if not exists public.expenses (
  id          text primary key,
  description text not null default '',
  amount      numeric(12,2) not null default 0 check (amount >= 0),
  kind        text not null default 'despesa'
              check (kind in ('despesa', 'sangria', 'suprimento')),
  data_epoch  int not null default 0 check (data_epoch >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists expenses_created_idx on public.expenses (created_at desc);

create table if not exists public.cash_sessions (
  id              text primary key,
  opened_at       timestamptz not null default now(),
  closed_at       timestamptz,
  opening_balance numeric(12,2) not null default 0,
  closing_balance numeric(12,2),
  opened_by       text not null default '',
  closed_by       text,
  data_epoch      int not null default 0 check (data_epoch >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (closed_at is null or closed_at >= opened_at)
);
create index if not exists cash_sessions_opened_idx
  on public.cash_sessions (opened_at desc);

-- Avisos WhatsApp (OS e UniTV). claim_* = reivindicação atômica de
-- envio (ver claim_notification / claim_next_notification).
create table if not exists public.notifications (
  id              text primary key,
  kind            text not null default 'os' check (kind in ('os', 'unitv')),
  subscription_id text, -- FK adicionada após subscriptions existir (abaixo)
  unitv_stage     text check (unitv_stage is null or unitv_stage in ('vencendo', 'hoje', 'vencido')),
  cycle_expires_at date,
  title           text,
  order_id        text references public.orders (id) on delete set null,
  order_number    int,
  phone           text not null default '',
  message         text not null default '',
  status          text not null default 'pendente'
                  check (status in ('pendente', 'enviado', 'descartado')),
  created_by_id   text,
  created_by_name text,
  sent_via        text check (sent_via is null or sent_via in ('automatico', 'manual')),
  sent_at         timestamptz,
  auto_error      text,
  claim_by        text,
  claim_name      text,
  claim_at        timestamptz,
  claim_until     timestamptz,
  data_epoch      int not null default 0 check (data_epoch >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists notifications_pending_idx
  on public.notifications (created_at) where status = 'pendente';
create index if not exists notifications_order_idx on public.notifications (order_id);
create index if not exists notifications_subscription_idx
  on public.notifications (subscription_id);

-- Compatibilidades confirmadas na loja (source='loja'; a base de
-- referência do sistema não mora no banco). Sobrevivem à limpeza total.
create table if not exists public.compatibilities (
  id         text primary key,
  kind       text not null check (kind in ('capa', 'pelicula')),
  models     text[] not null check (cardinality(models) > 0),
  confidence text not null default 'alta' check (confidence in ('alta', 'media')),
  note       text not null default '',
  source     text not null default 'loja' check (source = 'loja'),
  data_epoch int not null default 0 check (data_epoch >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Assinaturas UniTV: usuário do painel, plano, valor, vencimento.
-- Senha do cliente NUNCA é guardada. Assinante não é cliente da
-- assistência (customer_id é só legado de leitura).
create table if not exists public.subscriptions (
  id              text primary key,
  name            text,
  phone           text,
  customer_id     text references public.customers (id) on delete set null,
  plan            text not null default 'mensal'
                  check (plan in ('mensal', 'trimestral', 'anual')),
  price           numeric(12,2) not null default 0 check (price >= 0),
  started_at      date,
  expires_at      date,
  username        text not null default '',
  last_renewed_at timestamptz,
  data_epoch      int not null default 0 check (data_epoch >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists subscriptions_expires_idx on public.subscriptions (expires_at);
create index if not exists subscriptions_username_idx on public.subscriptions (username);

-- Sinal de vida do enviador oficial do WhatsApp (substitui o documento
-- __whatsapp_enviador__ que hoje mora dentro de notifications).
create table if not exists public.whatsapp_heartbeat (
  id           int primary key check (id = 1),
  sender_id    text,
  sender_name  text,
  sender_number text,
  sender_since timestamptz,
  last_seen_at timestamptz,
  blocked_id   text,
  blocked_name text,
  blocked_at   timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- notifications.subscription_id referencia subscriptions, criada depois
-- dela neste arquivo: a FK é adicionada aqui se ainda não existir.
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'notifications_subscription_fk'
  ) then
    alter table public.notifications
      add constraint notifications_subscription_fk
      foreign key (subscription_id) references public.subscriptions (id)
      on delete set null;
  end if;
exception when duplicate_object then null;
end $$;

-- ---------------------------------------------------------------------
-- Tabelas privadas (schema não exposto; sem grant para cliente nenhum)
-- ---------------------------------------------------------------------

-- Hash scrypt do PIN + bloqueio por tentativas (credentials de hoje).
-- salt/hash nulos = usuário criado, PIN ainda não definido (ou registro
-- só de tentativas falhas do bootstrap). params guarda os parâmetros
-- do scrypt usados, para migrar o hash atual sem forçar troca de PIN
-- e para reforçar no futuro com rehash no login.
create table if not exists private.credentials (
  user_id         text primary key references public.users (id) on delete cascade,
  salt            text,
  hash            text,
  params          jsonb not null default '{}'::jsonb,
  failed_attempts int not null default 0 check (failed_attempts >= 0),
  locked_until    timestamptz,
  token_version   int not null default 1 check (token_version >= 1),
  pin_updated_at  timestamptz,
  last_login_at   timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((salt is null) = (hash is null))
);

-- Refresh tokens opacos (só o sha256 fica no banco), com rotação e
-- detecção de reuso por família. Cookie HttpOnly na Vercel; o JWT de
-- acesso é curto (1h) e o /api/refresh emite outro.
create table if not exists private.refresh_tokens (
  id            uuid primary key default gen_random_uuid(),
  user_id       text not null references public.users (id) on delete cascade,
  token_hash    text not null unique,
  family_id     uuid not null,
  token_version int not null,
  expires_at    timestamptz not null,
  used_at       timestamptz,
  revoked_at    timestamptz,
  replaced_by   uuid references private.refresh_tokens (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists refresh_tokens_user_idx on private.refresh_tokens (user_id);
create index if not exists refresh_tokens_family_idx on private.refresh_tokens (family_id);

-- Token do programinha do PC da loja (gateway WhatsApp), se ele for
-- falar com a API sem login de usuário: só o sha256 fica no banco,
-- vinculado ao sender_id designado em settings.
create table if not exists private.device_tokens (
  id           uuid primary key default gen_random_uuid(),
  name         text not null default '',
  sender_id    text not null,
  token_hash   text not null unique,
  active       boolean not null default true,
  last_seen_at timestamptz,
  created_at timestamptz not null default now()
);

-- Janelas de limite de tentativas (login por IP, consulta pública por
-- IP e por número de OS). Chave sempre com hash do IP, nunca o IP cru.
create table if not exists private.rate_limit_buckets (
  key          text primary key,
  window_start timestamptz not null default now(),
  count        int not null default 0 check (count >= 0)
);

create table if not exists private.audit_log (
  id            bigint generated always as identity primary key,
  actor_user_id text,
  action        text not null,
  detail        jsonb not null default '{}'::jsonb,
  created_at    timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Helpers de JWT / papel (usados nas policies)
-- ---------------------------------------------------------------------
create or replace function private.jwt_claims()
returns jsonb
language sql stable
set search_path = ''
as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb)
$$;

create or replace function private.claim_app_user_id()
returns text
language sql stable
set search_path = ''
as $$ select private.jwt_claims() ->> 'app_user_id' $$;

create or replace function private.claim_app_role()
returns text
language sql stable
set search_path = ''
as $$ select private.jwt_claims() ->> 'app_role' $$;

-- Papel válido = claim confere com a linha ATUAL do usuário e com a
-- versão do token (troca de PIN incrementa token_version e revoga os
-- JWTs antigos). security definer para ler private.credentials.
-- FALLBACK REALTIME (provado em teste 30/12/2026): a checagem de RLS
-- do Realtime não repassa as claims customizadas (app_user_id/
-- app_role/pdv_token_version) — só as padrão (sub/role/aud). Sem
-- app_user_id, a identidade vem do sub (= users.auth_uuid) e o papel
-- da linha atual; token_version só é conferida quando presente (no
-- PostgREST ela sempre vem; no Realtime, sessão revogada pode seguir
-- recebendo eventos até o JWT expirar, máx. 1h — leitura/escrita via
-- PostgREST já estão revogadas na hora).
create or replace function private.claim_sub_uuid()
returns uuid
language sql stable
set search_path = ''
as $$
  select case
    when private.jwt_claims() ->> 'sub'
         ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    then (private.jwt_claims() ->> 'sub')::uuid
  end
$$;

create or replace function private.current_app_user_id()
returns text
language sql stable security definer
set search_path = ''
as $$
  select coalesce(
    private.claim_app_user_id(),
    (select u.id from public.users u
      where u.auth_uuid = private.claim_sub_uuid())
  )
$$;

create or replace function private.is_staff()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.users u
    join private.credentials c on c.user_id = u.id
    where u.id = private.current_app_user_id()
      and (private.claim_app_role() is null
           or u.role = private.claim_app_role())
      and u.role in ('admin', 'caixa', 'tecnico')
      and u.active
      and (private.jwt_claims() ->> 'pdv_token_version' is null
           or c.token_version = (private.jwt_claims() ->> 'pdv_token_version')::int)
  )
$$;

create or replace function private.is_admin()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.users u
    join private.credentials c on c.user_id = u.id
    where u.id = private.current_app_user_id()
      and u.role = 'admin'
      and (private.claim_app_role() is null
           or private.claim_app_role() = 'admin')
      and u.active
      and (private.jwt_claims() ->> 'pdv_token_version' is null
           or c.token_version = (private.jwt_claims() ->> 'pdv_token_version')::int)
  )
$$;

revoke all on function private.jwt_claims(), private.claim_app_user_id(),
  private.claim_app_role(), private.claim_sub_uuid(),
  private.current_app_user_id(), private.is_staff(), private.is_admin()
  from public, anon;
grant execute on function private.jwt_claims(), private.claim_app_user_id(),
  private.claim_app_role(), private.claim_sub_uuid(),
  private.current_app_user_id(), private.is_staff(), private.is_admin()
  to authenticated, service_role;

-- ---------------------------------------------------------------------
-- Triggers: updated_at, época, imutáveis, teto de fotos
-- ---------------------------------------------------------------------
create or replace function private.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- Trava de geração: escrita de cliente (authenticated) em tabela de
-- dados exige header x-pdv-epoch == geração atual e data_epoch da
-- linha == geração atual. service_role/postgres (migração, RPCs
-- definer) passam; reset usa pdv.bypass_epoch=on dentro da transação.
-- O SELECT ... FOR SHARE em counters serializa com a limpeza total:
-- escrita em andamento termina antes da cerca subir, e escrita nova
-- depois da cerca lê a geração nova e é recusada pelo header velho.
create or replace function private.guard_epoch()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_epoch  int;
  v_header text;
  v_row_epoch int;
begin
  -- ATENÇÃO: esta função é security definer, então current_user aqui é
  -- sempre o dono (postgres) — quem distingue cliente de servidor é a
  -- claim do JWT: sem claims (SQL direto/importação) ou service_role
  -- (servidor) passam; authenticated (direto ou via RPC) precisa do
  -- header x-pdv-epoch igual à geração atual. O cliente manda o header
  -- em toda requisição PostgREST (ver contrato-backend.md).
  if coalesce(current_setting('pdv.bypass_epoch', true), '') = 'on'
     or coalesce(current_setting('pdv.internal_write', true), '') = 'on'
     or private.jwt_claims() = '{}'::jsonb
     or private.jwt_claims() ->> 'role' = 'service_role' then
    return coalesce(new, old);
  end if;

  select data_epoch into v_epoch
    from public.counters where id = 1 for share;
  if v_epoch is null then
    raise exception 'counters_missing' using errcode = 'P0001';
  end if;

  v_header := nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-pdv-epoch';
  if v_header is null or v_header !~ '^[0-9]+$' or v_header::int <> v_epoch then
    raise exception 'data_epoch_mismatch: aparelho em geração antiga, recarregar os dados'
      using errcode = 'P0001';
  end if;

  if tg_op in ('INSERT', 'UPDATE') then
    v_row_epoch := (to_jsonb(new) ->> 'data_epoch')::int;
    if v_row_epoch is not null and v_row_epoch <> v_epoch then
      raise exception 'data_epoch_mismatch: registro em geração antiga'
        using errcode = 'P0001';
    end if;
  end if;

  return coalesce(new, old);
end $$;

-- Colunas que cliente nenhum muda depois de criar (número de OS/venda,
-- id, legacy_id, created_at...). Correção excepcional é via servidor.
create or replace function private.protect_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  col text;
begin
  if current_user in ('postgres', 'service_role')
     or coalesce(current_setting('pdv.bypass_epoch', true), '') = 'on' then
    return new;
  end if;
  foreach col in array tg_argv loop
    if (to_jsonb(old) -> col) is distinct from (to_jsonb(new) -> col) then
      raise exception 'immutable_column: %', col using errcode = 'P0001';
    end if;
  end loop;
  return new;
end $$;

create or replace function private.limit_order_photos()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if (select count(*) from public.order_photos
       where order_id = new.order_id and id <> new.id) >= 4 then
    raise exception 'order_photo_limit: máximo de 4 fotos por OS'
      using errcode = 'P0001';
  end if;
  return new;
end $$;

do $$
declare
  t text;
  epoch_tables text[] := array[
    'customers','products','orders','order_photos','sales','expenses',
    'cash_sessions','notifications','compatibilities','subscriptions',
    'panel_credits','whatsapp_heartbeat'
  ];
  touch_tables text[] := array[
    'users','settings','counters','panel_credits','customers','products',
    'orders','order_photos','sales','expenses','cash_sessions',
    'notifications','compatibilities','subscriptions','whatsapp_heartbeat'
  ];
begin
  foreach t in array touch_tables loop
    execute format('drop trigger if exists trg_touch on public.%I', t);
    execute format(
      'create trigger trg_touch before update on public.%I
         for each row execute function private.touch_updated_at()', t);
  end loop;
  foreach t in array epoch_tables loop
    execute format('drop trigger if exists trg_guard_epoch on public.%I', t);
    execute format(
      'create trigger trg_guard_epoch before insert or update or delete
         on public.%I for each row execute function private.guard_epoch()', t);
  end loop;
end $$;

drop trigger if exists trg_immutable on public.users;
create trigger trg_immutable before update on public.users
  for each row execute function private.protect_immutable('id','auth_uuid','created_at');
drop trigger if exists trg_immutable on public.customers;
create trigger trg_immutable before update on public.customers
  for each row execute function private.protect_immutable('id','legacy_id','created_at');
drop trigger if exists trg_immutable on public.products;
create trigger trg_immutable before update on public.products
  for each row execute function private.protect_immutable('id','legacy_id','created_at');
drop trigger if exists trg_immutable on public.orders;
create trigger trg_immutable before update on public.orders
  for each row execute function private.protect_immutable('id','number','legacy_id','created_at');
drop trigger if exists trg_immutable on public.sales;
create trigger trg_immutable before update on public.sales
  for each row execute function private.protect_immutable('id','number','created_at');
drop trigger if exists trg_immutable on public.expenses;
create trigger trg_immutable before update on public.expenses
  for each row execute function private.protect_immutable('id','created_at');
drop trigger if exists trg_immutable on public.cash_sessions;
create trigger trg_immutable before update on public.cash_sessions
  for each row execute function private.protect_immutable('id','created_at');
drop trigger if exists trg_immutable on public.notifications;
create trigger trg_immutable before update on public.notifications
  for each row execute function private.protect_immutable('id','created_at');
drop trigger if exists trg_immutable on public.compatibilities;
create trigger trg_immutable before update on public.compatibilities
  for each row execute function private.protect_immutable('id','created_at');
drop trigger if exists trg_immutable on public.subscriptions;
create trigger trg_immutable before update on public.subscriptions
  for each row execute function private.protect_immutable('id','created_at');
drop trigger if exists trg_immutable on public.order_photos;
create trigger trg_immutable before update on public.order_photos
  for each row execute function private.protect_immutable('id','created_at');

drop trigger if exists trg_photo_limit on public.order_photos;
create trigger trg_photo_limit before insert or update of order_id
  on public.order_photos
  for each row execute function private.limit_order_photos();

-- ---------------------------------------------------------------------
-- RLS + grants (espelho de firestore.rules, com os reforços do topo)
-- ---------------------------------------------------------------------
do $$
declare
  t text;
  staff_tables text[] := array[
    'customers','products','orders','order_photos','sales','expenses',
    'cash_sessions','notifications','compatibilities','subscriptions'
  ];
  all_public text[] := array[
    'users','settings','counters','panel_credits','whatsapp_heartbeat',
    'customers','products','orders','order_photos','sales','expenses',
    'cash_sessions','notifications','compatibilities','subscriptions'
  ];
begin
  foreach t in array all_public loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
  end loop;

  -- Tabelas de dados: equipe (admin/caixa/tecnico) lê e escreve,
  -- inclusive delete — mesma régua atual. A trava de época é trigger.
  -- (select private.is_staff()) vira initplan: 1 conferência por
  -- consulta, não por linha.
  foreach t in array staff_tables loop
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('drop policy if exists staff_select on public.%I', t);
    execute format('drop policy if exists staff_insert on public.%I', t);
    execute format('drop policy if exists staff_update on public.%I', t);
    execute format('drop policy if exists staff_delete on public.%I', t);
    execute format(
      'create policy staff_select on public.%I for select to authenticated
         using ((select private.is_staff()))', t);
    execute format(
      'create policy staff_insert on public.%I for insert to authenticated
         with check ((select private.is_staff()))', t);
    execute format(
      'create policy staff_update on public.%I for update to authenticated
         using ((select private.is_staff()))
         with check ((select private.is_staff()))', t);
    execute format(
      'create policy staff_delete on public.%I for delete to authenticated
         using ((select private.is_staff()))', t);
  end loop;
end $$;

-- users: leitura da equipe (a UI precisa dos nomes); escrita só admin.
grant select, insert, update, delete on public.users to authenticated;
drop policy if exists users_select on public.users;
drop policy if exists users_insert on public.users;
drop policy if exists users_update on public.users;
drop policy if exists users_delete on public.users;
create policy users_select on public.users for select to authenticated
  using ((select private.is_staff()));
create policy users_insert on public.users for insert to authenticated
  with check ((select private.is_admin()));
create policy users_update on public.users for update to authenticated
  using ((select private.is_admin())) with check ((select private.is_admin()));
create policy users_delete on public.users for delete to authenticated
  using ((select private.is_admin()));

-- settings: leitura da equipe; escrita só admin; delete ninguém.
grant select, insert, update on public.settings to authenticated;
drop policy if exists settings_select on public.settings;
drop policy if exists settings_insert on public.settings;
drop policy if exists settings_update on public.settings;
create policy settings_select on public.settings for select to authenticated
  using ((select private.is_staff()));
create policy settings_insert on public.settings for insert to authenticated
  with check ((select private.is_admin()));
create policy settings_update on public.settings for update to authenticated
  using ((select private.is_admin())) with check ((select private.is_admin()));

-- counters: cliente só lê. Número só via RPC; época só via reset.
grant select on public.counters to authenticated;
drop policy if exists counters_select on public.counters;
create policy counters_select on public.counters for select to authenticated
  using ((select private.is_staff()));

-- panel_credits: equipe lê e lança (com trava de época no trigger).
grant select, update on public.panel_credits to authenticated;
drop policy if exists panel_credits_select on public.panel_credits;
drop policy if exists panel_credits_update on public.panel_credits;
create policy panel_credits_select on public.panel_credits for select to authenticated
  using ((select private.is_staff()));
create policy panel_credits_update on public.panel_credits for update to authenticated
  using ((select private.is_staff())) with check ((select private.is_staff()));

-- whatsapp_heartbeat: equipe lê e o enviador atualiza o sinal de vida.
grant select, insert, update on public.whatsapp_heartbeat to authenticated;
drop policy if exists heartbeat_select on public.whatsapp_heartbeat;
drop policy if exists heartbeat_insert on public.whatsapp_heartbeat;
drop policy if exists heartbeat_update on public.whatsapp_heartbeat;
create policy heartbeat_select on public.whatsapp_heartbeat for select to authenticated
  using ((select private.is_staff()));
create policy heartbeat_insert on public.whatsapp_heartbeat for insert to authenticated
  with check ((select private.is_staff()));
create policy heartbeat_update on public.whatsapp_heartbeat for update to authenticated
  using ((select private.is_staff())) with check ((select private.is_staff()));

-- Privadas: RLS ligado, nenhum grant, nenhuma policy. Só postgres
-- (dono, via RPCs definer) e service_role (bypass de RLS, mas sem
-- grant de tabela: acesso direto também negado de propósito).
alter table private.credentials enable row level security;
alter table private.refresh_tokens enable row level security;
alter table private.device_tokens enable row level security;
alter table private.rate_limit_buckets enable row level security;
alter table private.audit_log enable row level security;
revoke all on all tables in schema private from public, anon, authenticated, service_role;

-- Seeds dos singletons (a migração sobrescreve com os valores reais).
insert into public.counters (id) values (1) on conflict (id) do nothing;
insert into public.panel_credits (id) values (1) on conflict (id) do nothing;
insert into public.settings (id) values (1) on conflict (id) do nothing;
insert into public.whatsapp_heartbeat (id) values (1) on conflict (id) do nothing;

-- ---------------------------------------------------------------------
-- Realtime (postgres_changes com RLS). order_photos fica fora (peso);
-- private nunca entra. REPLICA IDENTITY FULL para o evento de delete
-- trazer a linha antiga inteira (o cliente precisa do id/época).
-- ---------------------------------------------------------------------
do $$
declare
  t text;
  rt_tables text[] := array[
    'users','settings','counters','panel_credits','whatsapp_heartbeat',
    'customers','products','orders','sales','expenses','cash_sessions',
    'notifications','compatibilities','subscriptions'
  ];
begin
  foreach t in array rt_tables loop
    execute format('alter table public.%I replica identity full', t);
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- =====================================================================
-- RPCs operacionais (cliente logado)
-- Todas security definer com search_path vazio; EXECUTE revogado de
-- public/anon e liberado só para authenticated (a conferência de papel
-- e época é dentro da função).
-- =====================================================================

-- Reserva atômica de número de OS. p_floor = contador local do aparelho
-- (OS criada offline): a reserva nunca devolve número abaixo dele,
-- mesma regra do nextCounterValue atual. Época errada = erro
-- data_epoch_mismatch e o cliente descarta a fila e recarrega.
create or replace function public.reserve_order_number(p_epoch int, p_floor int default null)
returns int
language plpgsql security definer
set search_path = ''
as $$
declare
  v_reserved int;
begin
  if not private.is_staff() then
    raise exception 'not_staff' using errcode = '42501';
  end if;
  if p_floor is not null and (p_floor < 1001 or p_floor > 100000000) then
    raise exception 'invalid_floor' using errcode = 'P0001';
  end if;
  update public.counters
     set next_order_number = greatest(next_order_number, coalesce(p_floor, 1001), 1001) + 1
   where id = 1 and data_epoch = p_epoch
  returning next_order_number - 1 into v_reserved;
  if v_reserved is null then
    raise exception 'data_epoch_mismatch: recarregar os dados' using errcode = 'P0001';
  end if;
  return v_reserved;
end $$;

create or replace function public.reserve_sale_number(p_epoch int, p_floor int default null)
returns int
language plpgsql security definer
set search_path = ''
as $$
declare
  v_reserved int;
begin
  if not private.is_staff() then
    raise exception 'not_staff' using errcode = '42501';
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

-- Baixa/devolução de estoque como delta atômico (stockDeltas de hoje):
-- dois PCs baixando o mesmo produto não perdem decremento.
create or replace function public.adjust_stock(p_product_id text, p_delta int, p_epoch int)
returns int
language plpgsql security definer
set search_path = ''
as $$
declare
  v_stock int;
begin
  if not private.is_staff() then
    raise exception 'not_staff' using errcode = '42501';
  end if;
  if not exists (select 1 from public.counters where id = 1 and data_epoch = p_epoch) then
    raise exception 'data_epoch_mismatch: recarregar os dados' using errcode = 'P0001';
  end if;
  perform set_config('pdv.internal_write', 'on', true);
  update public.products
     set stock = stock + p_delta
   where id = p_product_id and data_epoch = p_epoch
  returning stock into v_stock;
  if v_stock is null then
    raise exception 'product_not_found' using errcode = 'P0001';
  end if;
  return v_stock;
end $$;

-- Reivindicação atômica de um aviso WhatsApp específico: só um PC
-- pega; o outro recebe claimed=false e não envia (sem duplicado).
-- Se houver enviador oficial designado em settings, só ele reivindica.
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
  if not private.is_staff() then
    raise exception 'not_staff' using errcode = '42501';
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

-- Reivindica o próximo aviso pendente (fila do gateway), mais antigo
-- primeiro, com SKIP LOCKED: vários PCs chamando ao mesmo tempo pegam
-- avisos diferentes, nunca o mesmo. Aviso UniTV só entra se o automático
-- estiver ligado em settings.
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
  if not private.is_staff() then
    raise exception 'not_staff' using errcode = '42501';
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

-- Fecha a reivindicação: sucesso marca enviado; erro guarda auto_error,
-- libera a reivindicação e o aviso segue pendente. Só quem reivindicou.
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
  if not private.is_staff() then
    raise exception 'not_staff' using errcode = '42501';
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

revoke all on function
  public.reserve_order_number(int, int),
  public.reserve_sale_number(int, int),
  public.adjust_stock(text, int, int),
  public.claim_notification(text, text, text, int, int),
  public.claim_next_notification(text, text, int, text[], int),
  public.finish_notification_claim(text, text, boolean, text, text)
  from public, anon;
grant execute on function
  public.reserve_order_number(int, int),
  public.reserve_sale_number(int, int),
  public.adjust_stock(text, int, int),
  public.claim_notification(text, text, text, int, int),
  public.claim_next_notification(text, text, int, text[], int),
  public.finish_notification_claim(text, text, boolean, text, text)
  to authenticated, service_role;

-- =====================================================================
-- Limite de tentativas + consulta pública de OS (só via servidor)
-- public_order_status é liberada APENAS para service_role: quem chama
-- é a função /api/status da Vercel, que passa o hash do IP. Se fosse
-- liberada para anon, o limite por IP seria forjável chamando a RPC
-- direto. Cliente anônimo não tem grant em tabela nenhuma.
-- =====================================================================
create or replace function private.rate_limit_consume(
  p_key text, p_limit int, p_window_seconds int
)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  v_count int;
begin
  insert into private.rate_limit_buckets as b (key, window_start, count)
  values (p_key, now(), 1)
  on conflict (key) do update
    set count = case when b.window_start < now() - make_interval(secs => p_window_seconds)
                     then 1 else b.count + 1 end,
        window_start = case when b.window_start < now() - make_interval(secs => p_window_seconds)
                            then now() else b.window_start end
  returning b.count into v_count;
  return v_count <= p_limit;
end $$;

create or replace function private.rate_limit_exceeded(
  p_key text, p_limit int, p_window_seconds int
)
returns boolean
language sql security definer
set search_path = ''
as $$
  select coalesce((
    select count >= p_limit
      from private.rate_limit_buckets
     where key = p_key
       and window_start >= now() - make_interval(secs => p_window_seconds)
  ), false)
$$;

create or replace function private.rate_limit_record(p_key text, p_window_seconds int)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  perform private.rate_limit_consume(p_key, 2147483647, p_window_seconds);
end $$;

revoke all on function
  private.rate_limit_consume(text, int, int),
  private.rate_limit_exceeded(text, int, int),
  private.rate_limit_record(text, int)
  from public, anon, authenticated;

-- Telefone da consulta pública: regra EXATA atual de api/_lib/phone.ts
-- (conferida no repo): só dígitos, informado com pelo menos 8, igualdade
-- ou últimos 8 dígitos de um terminando o outro. Vazio nunca confere.
create or replace function private.normalize_phone(p_phone text)
returns text
language sql immutable
set search_path = ''
as $$ select regexp_replace(coalesce(p_phone, ''), '\D', '', 'g') $$;

create or replace function private.phone_matches(p_registered text, p_informed text)
returns boolean
language sql immutable
set search_path = ''
as $$
  select case
    when private.normalize_phone(p_registered) = ''
      or length(private.normalize_phone(p_informed)) < 8 then false
    when private.normalize_phone(p_registered) = private.normalize_phone(p_informed) then true
    when private.normalize_phone(p_registered)
           like '%' || right(private.normalize_phone(p_informed), 8) then true
    when private.normalize_phone(p_informed)
           like '%' || right(private.normalize_phone(p_registered), 8) then true
    else false
  end
$$;

revoke all on function private.normalize_phone(text), private.phone_matches(text, text)
  from public, anon, authenticated;

-- Consulta pública: número da OS + telefone do cadastro.
-- Devolve SÓ os campos seguros atuais (mesmo contrato de /api/status):
-- número, status, marca/modelo, previsão, diagnóstico, serviço, total,
-- pago, garantia e telefone da loja. Nunca IMEI, senha do aparelho,
-- observações internas, nome/telefone/CPF do cliente ou fotos.
-- "OS inexistente" e "telefone não confere" são o mesmo not_found.
-- Limites: 20 consultas/min por IP (hash) e 30 falhas/hora por número
-- (trava chute distribuído de telefone sem punir quem acerta).
create or replace function public.public_order_status(
  p_number int, p_phone text, p_ip_hash text
)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
  v_customer_phone text;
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

  select * into v_order from public.orders where number = p_number;
  if v_order.id is not null and v_order.customer_id is not null then
    select phone into v_customer_phone
      from public.customers where id = v_order.customer_id;
  end if;

  if v_order.id is null or not private.phone_matches(v_customer_phone, p_phone) then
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

revoke all on function public.public_order_status(int, text, text)
  from public, anon, authenticated;
grant execute on function public.public_order_status(int, text, text)
  to service_role;

-- =====================================================================
-- Limpeza total (só admin, época +1, uma transação só)
-- Espelha api/reset-data.ts: apaga dados da loja, zera numeração
-- (OS #1001, venda #5001), preserva users/credenciais/settings e as
-- compatibilidades (recarimbadas para a geração nova), zera créditos.
-- Papel conferido na claim E na linha atual (is_admin), confirmação
-- exata obrigatória. Diferente do Firestore, aqui é atômico: ou apaga
-- tudo e sobe a época, ou não acontece nada.
-- =====================================================================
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
         reset_at = now(),
         reset_by = private.current_app_user_id()
   where id = 1
  returning data_epoch into v_epoch;
  if v_epoch is null then
    raise exception 'counters_missing' using errcode = 'P0001';
  end if;

  foreach t in array array[
    'notifications','sales','orders','expenses','cash_sessions',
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
    'deleted', v_deleted
  );
end $$;

revoke all on function public.reset_shop_data(text) from public, anon;
grant execute on function public.reset_shop_data(text) to authenticated, service_role;

-- =====================================================================
-- RPCs de autenticação (SÓ service_role — funções da Vercel)
-- O hash scrypt sai daqui apenas para o servidor conferir o PIN;
-- cliente nenhum (anon/authenticated) executa estas funções.
-- Fluxo do /api/login: auth_lookup_user -> confere lock + scrypt no
-- servidor (timingSafeEqual; usuário inexistente confere contra hash
-- dummy para não vazar existência pelo tempo) -> auth_record_login_*
-- -> emite JWT HS256 (1h) + refresh opaco (cookie HttpOnly) gravado
-- via auth_create_refresh_token. Sem fallback local: servidor sem
-- service role/JWT secret = 503, como hoje.
--
-- LIÇÃO DO INCIDENTE DE 29/12/2026 (cota do Firestore estourou, o
-- /api/login lia a coleção users inteira, levava RESOURCE_EXHAUSTED
-- e a tela traduzia como "senha incorreta"): aqui o login dos 3
-- acessos NÃO depende de cota de leitura — Postgres não cobra por
-- documento lido; auth_lookup_user é 1 linha pelo índice único de
-- lower(name), sem varredura de coleção e sem ler a base da loja.
-- Contrato de erro obrigatório no servidor/tela:
--   401 genérico  = só usuário inexistente, PIN errado ou bloqueio
--                   (5 tentativas/15 min, preservado);
--   503 honesto   = qualquer erro de infra (RPC fora, timeout, rede,
--                   env faltando, projeto pausado) com mensagem do
--                   tipo "banco temporariamente indisponível —
--                   sua senha não foi alterada";
--   erro de infra NUNCA vira "senha incorreta", nem no login, nem
--   em change-pin/status/reset. Se gravar a falha/sucesso falhar,
--   também é 503 (não fingir que conferiu).
-- Limites que continuam existindo no plano gratuito (não são cota
-- de leitura): tamanho do banco, egress e pausa por inatividade —
-- monitorar; uso diário da loja mantém o projeto acordado.
-- =====================================================================

-- Importação dos hashes atuais (credentials/{userId} do Firestore):
-- script de migração roda NO SERVIDOR (Admin SDK + service_role),
-- lê salt/hash de lá e grava aqui chamando esta RPC. PIN em texto
-- puro não existe nesse caminho e hash nenhum passa pelo cliente,
-- por arquivo do repo ou por log. params precisa registrar os
-- parâmetros scrypt exatos do código atual (N/r/p/keylen e a
-- codificação de salt/hash) para o verify continuar batendo sem
-- ninguém trocar de senha; conferir em api/_lib/crypto antes.
-- Idempotente e conservadora: só grava se ainda não houver hash
-- (re-rodar a migração depois da virada não sobrescreve PIN novo).
-- failed_attempts/locked_until migram junto, para o bloqueio não
-- zerar na virada.
create or replace function public.auth_import_credential(
  p_user_id text, p_salt text, p_hash text, p_params jsonb,
  p_failed_attempts int default 0, p_locked_until timestamptz default null
)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_imported boolean;
begin
  if p_salt is null or p_hash is null then
    raise exception 'invalid_hash' using errcode = 'P0001';
  end if;
  insert into private.credentials as c
    (user_id, salt, hash, params, failed_attempts, locked_until)
  values (p_user_id, p_salt, p_hash, coalesce(p_params, '{}'::jsonb),
          greatest(0, coalesce(p_failed_attempts, 0)), p_locked_until)
  on conflict (user_id) do update
    set salt = p_salt, hash = p_hash, params = coalesce(p_params, '{}'::jsonb),
        failed_attempts = greatest(0, coalesce(p_failed_attempts, 0)),
        locked_until = p_locked_until, updated_at = now()
    where c.hash is null
  returning true into v_imported;
  return jsonb_build_object('imported', coalesce(v_imported, false));
end $$;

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
      'tokenVersion', c.token_version) end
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

-- Sucesso: zera tentativas/destrava. p_salt/p_hash/p_params só vêm
-- quando o servidor quer gravar hash novo (migração de PIN legado,
-- bootstrap ou rehash com parâmetros mais fortes) — sem trocar a
-- versão do token, porque o PIN é o mesmo.
create or replace function public.auth_record_login_success(
  p_user_id text, p_salt text default null, p_hash text default null,
  p_params jsonb default null
)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_version int;
begin
  insert into private.credentials as c
    (user_id, salt, hash, params, failed_attempts, locked_until, last_login_at)
  values (p_user_id, p_salt, p_hash, coalesce(p_params, '{}'::jsonb), 0, null, now())
  on conflict (user_id) do update
    set salt = coalesce(p_salt, c.salt),
        hash = coalesce(p_hash, c.hash),
        params = coalesce(p_params, c.params),
        failed_attempts = 0,
        locked_until = null,
        last_login_at = now(),
        updated_at = now()
  returning c.token_version into v_version;
  return jsonb_build_object('tokenVersion', v_version);
end $$;

-- Troca/definição de PIN (/api/change-pin, que confere no servidor:
-- admin define de qualquer um; próprio usuário precisa do PIN atual).
-- Incrementa token_version e revoga refresh tokens: sessões antigas
-- caem na hora (is_staff/is_admin conferem a versão).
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
    (user_id, salt, hash, params, failed_attempts, locked_until, pin_updated_at)
  values (p_user_id, p_salt, p_hash, coalesce(p_params, '{}'::jsonb), 0, null, now())
  on conflict (user_id) do update
    set salt = p_salt, hash = p_hash, params = coalesce(p_params, '{}'::jsonb),
        failed_attempts = 0, locked_until = null,
        token_version = c.token_version + 1,
        pin_updated_at = now(), updated_at = now()
  returning c.token_version into v_version;

  update private.refresh_tokens set revoked_at = now()
   where user_id = p_user_id and revoked_at is null;

  insert into private.audit_log (actor_user_id, action, detail)
  values (p_actor_user_id, 'set_pin', jsonb_build_object('user_id', p_user_id));

  return jsonb_build_object('tokenVersion', v_version);
end $$;

-- Excluir credenciais (admin, ao excluir o usuário): login passa a
-- falhar e tokens vivos caem (is_staff exige linha em credentials).
create or replace function public.auth_delete_credentials(
  p_user_id text, p_actor_user_id text default null
)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
begin
  delete from private.refresh_tokens where user_id = p_user_id;
  delete from private.credentials where user_id = p_user_id;
  insert into private.audit_log (actor_user_id, action, detail)
  values (p_actor_user_id, 'delete_credentials',
          jsonb_build_object('user_id', p_user_id));
  return true;
end $$;

create or replace function public.auth_create_refresh_token(
  p_user_id text, p_token_hash text, p_family_id uuid, p_expires_at timestamptz
)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_version int;
begin
  select token_version into v_version
    from private.credentials where user_id = p_user_id;
  if v_version is null then
    raise exception 'credential_missing' using errcode = 'P0001';
  end if;
  insert into private.refresh_tokens
    (user_id, token_hash, family_id, token_version, expires_at)
  values (p_user_id, p_token_hash, p_family_id, v_version, p_expires_at)
  returning id into v_id;
  return v_id;
end $$;

-- Rotação de refresh: token usado de novo = reuso (roubo presumido),
-- revoga a família inteira. Devolve o usuário ATUAL (papel pode ter
-- mudado) para o servidor emitir o JWT novo com claims frescas.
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
           'tokenVersion', c.token_version)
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

create or replace function public.auth_revoke_refresh_tokens(p_user_id text)
returns boolean
language sql security definer
set search_path = ''
as $$
  update private.refresh_tokens set revoked_at = now()
   where user_id = p_user_id and revoked_at is null;
  select true
$$;

-- Limite genérico para o servidor (ex.: login por IP+usuário).
create or replace function public.consume_rate_limit(
  p_key text, p_limit int, p_window_seconds int
)
returns boolean
language sql security definer
set search_path = ''
as $$ select private.rate_limit_consume(p_key, p_limit, p_window_seconds) $$;

-- Gateway WhatsApp sem login de usuário: confere o token do aparelho
-- (hash) e devolve o sender_id vinculado. A função da Vercel então
-- chama claim_* com service_role em nome desse sender.
create or replace function public.auth_verify_device_token(p_token_hash text)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_sender text;
  v_name text;
begin
  update private.device_tokens set last_seen_at = now()
   where token_hash = p_token_hash and active
  returning sender_id, name into v_sender, v_name;
  if v_sender is null then
    return jsonb_build_object('result', 'invalid');
  end if;
  return jsonb_build_object('result', 'ok', 'senderId', v_sender, 'name', v_name);
end $$;

revoke all on function
  public.auth_import_credential(text, text, text, jsonb, int, timestamptz),
  public.auth_lookup_user(text),
  public.auth_record_login_failure(text),
  public.auth_record_login_success(text, text, text, jsonb),
  public.auth_set_pin(text, text, text, jsonb, text),
  public.auth_delete_credentials(text, text),
  public.auth_create_refresh_token(text, text, uuid, timestamptz),
  public.auth_rotate_refresh_token(text, text, timestamptz),
  public.auth_revoke_refresh_tokens(text),
  public.consume_rate_limit(text, int, int),
  public.auth_verify_device_token(text)
  from public, anon, authenticated;
grant execute on function
  public.auth_import_credential(text, text, text, jsonb, int, timestamptz),
  public.auth_lookup_user(text),
  public.auth_record_login_failure(text),
  public.auth_record_login_success(text, text, text, jsonb),
  public.auth_set_pin(text, text, text, jsonb, text),
  public.auth_delete_credentials(text, text),
  public.auth_create_refresh_token(text, text, uuid, timestamptz),
  public.auth_rotate_refresh_token(text, text, timestamptz),
  public.auth_revoke_refresh_tokens(text),
  public.consume_rate_limit(text, int, int),
  public.auth_verify_device_token(text)
  to service_role;

-- Logout: revoga a família do refresh token apresentado (cookie).
create or replace function public.auth_revoke_refresh_token(p_token_hash text)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  v_family uuid;
begin
  select family_id into v_family from private.refresh_tokens
   where token_hash = p_token_hash;
  if v_family is null then
    return false;
  end if;
  update private.refresh_tokens set revoked_at = now()
   where family_id = v_family and revoked_at is null;
  return true;
end $$;

revoke all on function public.auth_revoke_refresh_token(text)
  from public, anon, authenticated;
grant execute on function public.auth_revoke_refresh_token(text) to service_role;

-- =====================================================================
-- Sincronização incremental: sync_changes (delta + tombstones),
-- applied_diffs (idempotência da fila offline) e RPC apply_diff
-- (transacional, compatível com o Diff atual já mapeado campo a campo
-- para colunas normalizadas pelo cliente). Acrescentado em 30/12/2026
-- na revisão contra o repo (cloudSync.ts/types.ts).
--
-- Contrato do diff (JSON) — ver contrato-backend.md:
-- {
--   "diff_id": "uuid-ou-string-unica-por-lote",
--   "data_epoch": 0,
--   "upserts":     [{"table":"customers","row":{...colunas...}}, ...],
--   "patches":     [{"table":"orders","id":"...","fields":{...}}, ...],
--   "stock_deltas":[{"id":"produto","delta":-1}, ...],
--   "deletes":     [{"table":"customers","id":"..."}, ...],
--   "settings":    {...colunas de settings...} | null,
--   "panel_credits": 123 | null
-- }
-- Tabelas permitidas: users, customers, products, orders,
-- order_photos, sales, expenses, cash_sessions, notifications,
-- compatibilities, subscriptions. Colunas: só as reais da tabela
-- (validadas contra o catálogo); data_epoch é forçado pelo servidor;
-- id/number/legacy_id/legacy_number/created_at/auth_uuid não mudam
-- num update. users/settings só admin escreve (como firestore.rules).
-- Época divergente = erro data_epoch_mismatch (fila antiga descartada
-- pelo cliente). diff_id repetido na mesma época = duplicate:true,
-- sem aplicar de novo (estoque não baixa duas vezes no replay).
-- =====================================================================

-- Log de mudanças para delta offline. Linha inteira no insert/update;
-- tombstone (op=delete, data=linha antiga) no delete. order_photos
-- fica fora (peso): foto é buscada sob demanda; quando foto muda via
-- apply_diff, a OS é "tocada" para o outro aparelho saber e rebuscar.
-- Retenção: 90 dias (prune oportunista no apply_diff). Cursor mais
-- velho que o menor seq retido = leitura completa (sync_cursor_status).
create table if not exists public.sync_changes (
  seq        bigint generated always as identity primary key,
  table_name text not null,
  row_id     text not null,
  op         text not null check (op in ('insert', 'update', 'delete')),
  data       jsonb,
  data_epoch int not null default 0,
  actor_user_id text,
  diff_id    text,
  changed_at timestamptz not null default now()
);
create index if not exists sync_changes_changed_idx
  on public.sync_changes (changed_at);

alter table public.sync_changes enable row level security;
revoke all on public.sync_changes from public, anon, authenticated;
grant select on public.sync_changes to authenticated;
drop policy if exists sync_changes_select on public.sync_changes;
create policy sync_changes_select on public.sync_changes
  for select to authenticated using ((select private.is_staff()));
-- Fora da publicação Realtime de propósito: tempo real é nas tabelas
-- da loja; sync_changes é só para o delta ao (re)conectar.

-- Diffs já aplicados (idempotência do outbox). Privado: cliente nenhum
-- lê; só a RPC apply_diff (definer) grava/confere.
create table if not exists private.applied_diffs (
  diff_id    text primary key,
  user_id    text,
  data_epoch int not null,
  applied_at timestamptz not null default now()
);
alter table private.applied_diffs enable row level security;
revoke all on private.applied_diffs from public, anon, authenticated, service_role;
create index if not exists applied_diffs_applied_idx
  on private.applied_diffs (applied_at);

create or replace function private.record_sync_change()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_row jsonb := to_jsonb(coalesce(new, old));
  v_epoch int;
begin
  -- Limpeza total (bypass) e importação em massa (skip) não geram
  -- delta: época nova / leitura completa resolvem. Ver contrato.
  if coalesce(current_setting('pdv.bypass_epoch', true), '') = 'on'
     or coalesce(current_setting('pdv.skip_sync_changes', true), '') = 'on' then
    return coalesce(new, old);
  end if;
  v_epoch := nullif(v_row ->> 'data_epoch', '')::int;
  if v_epoch is null then
    select data_epoch into v_epoch from public.counters where id = 1;
  end if;
  insert into public.sync_changes
    (table_name, row_id, op, data, data_epoch, actor_user_id, diff_id)
  values (
    tg_table_name,
    coalesce(v_row ->> 'id', '1'),
    lower(tg_op),
    v_row,
    coalesce(v_epoch, 0),
    private.current_app_user_id(),
    nullif(current_setting('pdv.current_diff_id', true), '')
  );
  return coalesce(new, old);
end $$;

revoke all on function private.record_sync_change() from public, anon, authenticated;

do $$
declare
  t text;
  sync_tables text[] := array[
    'users','settings','counters','panel_credits','whatsapp_heartbeat',
    'customers','products','orders','sales','expenses','cash_sessions',
    'notifications','compatibilities','subscriptions'
  ];
begin
  foreach t in array sync_tables loop
    execute format('drop trigger if exists trg_sync_change on public.%I', t);
    execute format(
      'create trigger trg_sync_change after insert or update or delete
         on public.%I for each row execute function private.record_sync_change()', t);
  end loop;
end $$;

-- Cursor do delta: válido se nenhum seq entre o cursor e o fim foi
-- podado. Época vai junto: época diferente da local = leitura completa
-- (o cliente confere a época antes de usar o delta).
create or replace function public.sync_cursor_status(p_cursor bigint)
returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  v_min bigint;
  v_max bigint;
  v_epoch int;
begin
  if not private.is_staff() then
    raise exception 'not_staff' using errcode = '42501';
  end if;
  select min(seq) into v_min from public.sync_changes;
  select case when is_called then last_value else 0 end into v_max
    from public.sync_changes_seq_seq;
  select data_epoch into v_epoch from public.counters where id = 1;
  return jsonb_build_object(
    'dataEpoch', coalesce(v_epoch, 0),
    'minSeq', v_min,
    'maxSeq', coalesce(v_max, 0),
    'cursorValid', p_cursor is not null and p_cursor >= 0
      and p_cursor <= coalesce(v_max, 0)
      and (v_min is null or p_cursor >= v_min - 1)
  );
end $$;

revoke all on function public.sync_cursor_status(bigint) from public, anon;
grant execute on function public.sync_cursor_status(bigint)
  to authenticated, service_role;

-- Helpers internos do apply_diff (validação + escrita dinâmica segura:
-- tabela sai de lista fechada e coluna só entra se existir de verdade
-- na tabela; valores vão sempre por parâmetro via jsonb_populate_record).
create or replace function private.diff_table_columns(p_table text)
returns text[]
language sql stable security definer
set search_path = ''
as $$
  select coalesce(array_agg(a.attname order by a.attnum), '{}')
    from pg_catalog.pg_attribute a
    join pg_catalog.pg_class c on c.oid = a.attrelid
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relname = p_table
     and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
$$;

create or replace function private.apply_diff_upsert(
  p_table text, p_row jsonb, p_epoch int
)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_cols text[];
  v_keys text[];
  v_insert_cols text;
  v_update_set text;
  v_row jsonb := p_row;
begin
  if p_row is null or jsonb_typeof(p_row) <> 'object'
     or coalesce(btrim(p_row ->> 'id'), '') = '' then
    -- (id numérico de singleton também passa: ->> devolve '1')
    raise exception 'invalid_diff: upsert sem id em %', p_table using errcode = 'P0001';
  end if;
  -- Época forçada pelo servidor nas tabelas de dados.
  if p_table not in ('users', 'settings', 'whatsapp_heartbeat') then
    v_row := v_row || jsonb_build_object('data_epoch', p_epoch);
  end if;
  v_cols := private.diff_table_columns(p_table);
  select array_agg(k) into v_keys from jsonb_object_keys(v_row) as k;
  if exists (select 1 from unnest(v_keys) k where k <> all (v_cols)) then
    raise exception 'invalid_diff: coluna desconhecida em %', p_table
      using errcode = 'P0001';
  end if;
  select string_agg(quote_ident(k), ', ') into v_insert_cols
    from unnest(v_keys) k;
  select string_agg(format('%I = excluded.%I', k, k), ', ') into v_update_set
    from unnest(v_keys) k
   where k not in ('id', 'number', 'legacy_id', 'legacy_number',
                   'created_at', 'auth_uuid');
  if v_update_set is null then
    execute format(
      'insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1)
         on conflict (id) do nothing',
      p_table, v_insert_cols, v_insert_cols, p_table)
      using v_row;
  else
    execute format(
      'insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1)
         on conflict (id) do update set %s',
      p_table, v_insert_cols, v_insert_cols, p_table, v_update_set)
      using v_row;
  end if;
end $$;

create or replace function private.apply_diff_patch(
  p_table text, p_id text, p_fields jsonb, p_epoch int
)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_cols text[];
  v_keys text[];
  v_set text;
  v_fields jsonb := coalesce(p_fields, '{}'::jsonb);
  v_count int;
begin
  if coalesce(btrim(p_id), '') = '' or jsonb_typeof(v_fields) <> 'object' then
    raise exception 'invalid_diff: patch sem id em %', p_table using errcode = 'P0001';
  end if;
  -- Imutáveis e época nunca vêm do patch.
  v_fields := v_fields - 'id' - 'number' - 'legacy_id' - 'legacy_number'
              - 'created_at' - 'auth_uuid' - 'data_epoch' - 'updated_at';
  if p_table not in ('users', 'settings') then
    v_fields := v_fields || jsonb_build_object('data_epoch', p_epoch);
  end if;
  v_cols := private.diff_table_columns(p_table);
  select array_agg(k) into v_keys from jsonb_object_keys(v_fields) as k;
  if exists (select 1 from unnest(v_keys) k where k <> all (v_cols)) then
    raise exception 'invalid_diff: coluna desconhecida em %', p_table
      using errcode = 'P0001';
  end if;
  if v_keys is null or cardinality(v_keys) = 0 then
    return;
  end if;
  select string_agg(format('%I = r.%I', k, k), ', ') into v_set
    from unnest(v_keys) k;
  if p_table = 'settings' then
    execute format(
      'update public.settings x set %s
         from jsonb_populate_record(null::public.settings, $1) r
        where x.id = 1', v_set)
      using v_fields;
  else
    execute format(
      'update public.%I x set %s
         from jsonb_populate_record(null::public.%I, $1) r
        where x.id = $2',
      p_table, v_set, p_table)
      using v_fields, p_id;
  end if;
  get diagnostics v_count = row_count;
  if v_count = 0 then
    -- Patch em registro que sumiu no servidor: recria com os campos do
    -- patch + padrões da tabela (mesmo espírito do set-merge atual).
    -- Se faltar coluna obrigatória sem padrão (ex.: number da OS), o
    -- erro sobe e o diff inteiro volta atrás — fila não aplica metade.
    perform private.apply_diff_upsert(
      p_table, v_fields || jsonb_build_object('id', p_id), p_epoch);
  end if;
end $$;

revoke all on function
  private.diff_table_columns(text),
  private.apply_diff_upsert(text, jsonb, int),
  private.apply_diff_patch(text, text, jsonb, int)
  from public, anon, authenticated;

-- Aplica um diff inteiro numa transação só. Ordem interna segura para
-- FK: upserts/patches (pais antes de filhos), estoque, settings,
-- créditos e deletes por último (filhos antes de pais).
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
    'orders','order_photos','sales','expenses','cash_sessions',
    'notifications'];
  v_delete_order text[] := array[
    'order_photos','notifications','sales','expenses','cash_sessions',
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

-- Sinal de vida do enviador WhatsApp (substitui o doc especial
-- __whatsapp_enviador__): mesma regra de sessão do cloud.ts atual
-- (desde preservado se a última batida do mesmo PC foi há <=12 min).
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
  if not private.is_staff() then
    raise exception 'not_staff' using errcode = '42501';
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
  if not private.is_staff() then
    raise exception 'not_staff' using errcode = '42501';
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

revoke all on function
  public.whatsapp_heartbeat_beat(text, text, text, int),
  public.whatsapp_register_blocked(text, text, int)
  from public, anon;
grant execute on function
  public.whatsapp_heartbeat_beat(text, text, text, int),
  public.whatsapp_register_blocked(text, text, int)
  to authenticated, service_role;

-- Consulta de usuário por id para o servidor (change-pin/reset-data
-- conferem papel ATUAL, não só a claim). Só service_role.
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
      'tokenVersion', c.token_version) end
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

revoke all on function public.import_rows(text, jsonb, int)
  from public, anon, authenticated;
grant execute on function public.import_rows(text, jsonb, int) to service_role;

-- =====================================================================
-- Fim. Conferências antes de considerar aplicado:
-- 1. Exposed schemas do PostgREST = só public (private fora).
-- 2. Signups públicos do Supabase Auth desligados (auth é própria;
--    anon key sozinha não lê tabela nenhuma).
-- 3. Testar RLS com JWT forjado de cada papel + anon + token velho
--    (token_version) + header x-pdv-epoch velho.
-- 4. Carga inicial paginada no cliente (PostgREST corta em 1000
--    linhas por padrão): paginar por id e conferir contagem, como o
--    cacheIsComplete atual. Fotos sob demanda, fora da carga inicial.
-- =====================================================================
