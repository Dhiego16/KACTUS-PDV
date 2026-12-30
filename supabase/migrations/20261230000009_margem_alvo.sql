-- Margem alvo do relatório de peça encalhada/margem baixa (30/12/2026).
-- products.created_at já existe desde a 001 (idade do cadastro).
alter table public.settings
  add column if not exists margin_target_percent numeric(5,2) not null default 30
  check (margin_target_percent between 0 and 95);
