-- NFS-e: data de competência (prestação/conclusão do serviço),
-- separada da data de emissão (31/12/2026). Antes a DPS saía com
-- dCompet = dia de lançar a nota; OS antiga lançada depois mudava
-- o mês da receita no DAS. Agora a prévia nasce com a saída/entrega
-- da OS, editável, e o servidor guarda e usa essa data.
alter table public.nfse_invoices
  add column if not exists competence_date date;

-- Notas já lançadas: competência que foi no XML autorizado/DPS.
update public.nfse_invoices
set competence_date = substring(coalesce(nfse_xml, dps_xml, '')
  from '<dCompet>([0-9]{4}-[0-9]{2}-[0-9]{2})</dCompet>')::date
where competence_date is null
  and coalesce(nfse_xml, dps_xml, '') ~ '<dCompet>[0-9]{4}-[0-9]{2}-[0-9]{2}</dCompet>';
