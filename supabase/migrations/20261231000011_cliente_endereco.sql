-- Edição de dados do cliente (31/12/2026, pedido do Dhiego):
-- nome/telefone/CPF passam a ser editáveis na tela (colunas já
-- existiam) e o cadastro ganha endereço opcional.
-- Coluna anulável: cliente antigo fica sem endereço, sem travar
-- edição nem sincronização. RLS de customers não muda; apply_diff
-- valida colunas pelo catálogo.
alter table public.customers add column if not exists address text;
