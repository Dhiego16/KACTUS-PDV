-- Descartar rascunho NFS-e não emitido (pedido do Dono 31/12/2026):
-- status 'descartado' tira o rascunho de "Aguardando confirmação",
-- a OS volta para "OS sem nota" e o rascunho automático não recria
-- sozinho. Gerar de novo é manual, em linha nova (o índice único de
-- nota viva só cobre rascunho/enviando/autorizada).
alter table public.nfse_invoices
  drop constraint if exists nfse_invoices_status_check;
alter table public.nfse_invoices
  add constraint nfse_invoices_status_check
  check (status in ('rascunho', 'enviando', 'autorizada', 'rejeitada', 'cancelada', 'descartado'));
