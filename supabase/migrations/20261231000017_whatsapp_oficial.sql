-- WhatsApp oficial direto na Meta (31/12/2026), desligado por padrão.
-- Configuração sem segredo em settings; token/segredo do app/código
-- do webhook criptografados em tabela fechada só do servidor.
alter table public.settings add column if not exists whatsapp_official_config jsonb;
alter table public.notifications
  add column if not exists official_message_id text,
  add column if not exists official_status text check (official_status is null or official_status in ('aceito','enviado','entregue','lido','falhou')),
  add column if not exists official_delivered_at timestamptz,
  add column if not exists official_read_at timestamptz,
  add column if not exists official_error text;
alter table public.notifications drop constraint if exists notifications_sent_via_check;
alter table public.notifications add constraint notifications_sent_via_check
  check (sent_via is null or sent_via in ('automatico','manual','oficial'));
create unique index if not exists notifications_official_message_uidx
  on public.notifications(official_message_id) where official_message_id is not null;

create table if not exists public.whatsapp_official_secrets (
  id int primary key check(id=1),
  token_ciphertext text not null default '',
  app_secret_ciphertext text not null default '',
  webhook_verify_ciphertext text not null default '',
  installed_by text not null default '',
  installed_at timestamptz,
  updated_at timestamptz not null default now()
);
create table if not exists public.whatsapp_official_conversations (
  phone text primary key,
  last_inbound_at timestamptz not null,
  last_message_id text not null default '',
  updated_at timestamptz not null default now()
);
create table if not exists public.whatsapp_official_replies (
  id text primary key,
  phone text not null,
  body text not null default '',
  received_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
alter table public.whatsapp_official_secrets enable row level security;
alter table public.whatsapp_official_conversations enable row level security;
alter table public.whatsapp_official_replies enable row level security;
revoke all on public.whatsapp_official_secrets, public.whatsapp_official_conversations, public.whatsapp_official_replies from public, anon, authenticated;
grant all on public.whatsapp_official_secrets, public.whatsapp_official_conversations, public.whatsapp_official_replies to service_role;
