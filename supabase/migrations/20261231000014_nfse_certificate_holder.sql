-- Certificado de representante na NFS-e (31/12/2026).
-- A Sefin aceita assinatura de responsável legal, procurador com
-- procuração eletrônica vigente ou empresa da mesma raiz (FAQ
-- oficial 17.2/17.7/28.4); sem vínculo, rejeita E0718. Guardar o
-- tipo de titular e o vínculo declarado pelo Dono na instalação.
alter table public.nfse_certificate
  add column if not exists holder_kind text not null default 'cnpj',
  add column if not exists relationship text not null default 'proprio';
