-- OS parada (30/12/2026, ideia 1): data de entrada no status atual,
-- vínculo de retorno em garantia e lembrete manual enfileirado.
alter table public.orders add column if not exists status_changed_at timestamptz;
alter table public.orders add column if not exists warranty_of_order_id text
  references public.orders (id) on delete set null;
create index if not exists orders_status_changed_idx
  on public.orders (status, status_changed_at);
alter table public.notifications add column if not exists reminder_type text
  check (reminder_type is null or reminder_type in ('os-parada','conta-receber'));
alter table public.notifications add column if not exists receivable_id text;
alter table public.notifications add column if not exists installment_id text;
