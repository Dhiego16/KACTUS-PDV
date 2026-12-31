-- Chip na OS (31/12/2026, pedido do Dhiego): celular deixado com chip
-- ou sem chip, seleção obrigatória na criação manual nova no PDV.
-- Coluna anulável de propósito: OS antiga e vinda do SHOficina ficam
-- null = "Não informado", sem travar edição nem sincronização.
-- RLS da tabela orders não muda (policies existentes valem para a
-- coluna nova); apply_diff valida colunas pelo catálogo.
alter table public.orders add column if not exists has_chip boolean;
