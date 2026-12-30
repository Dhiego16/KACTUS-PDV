-- Relatório financeiro + lista de compras (30/12/2026, pedido do Dhiego).
-- products: estoque alvo e fornecedor para a lista de compras.
-- settings: lista de compras salva (jsonb, singleton).
-- O custo da peça da OS mora dentro de orders.parts (jsonb), sem coluna nova.
alter table public.products add column if not exists target_stock int;
alter table public.products add column if not exists supplier text;
alter table public.settings add column if not exists shopping_list jsonb;
