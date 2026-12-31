-- Certificado A1 da NFS-e instalado pelo PDV (31/12/2026).
--
-- O Dono envia o .pfx/.p12 e a senha num formulário HTTPS do PDV
-- (nunca no chat). O servidor valida titular/CNPJ, validade, cadeia
-- e chave privada e guarda arquivo e senha CRIPTOGRAFADOS
-- (AES-256-GCM) — a chave de criptografia vive só na variável
-- sensível do servidor NFSE_CERT_ENCRYPTION_KEY, fora do banco.
-- Sem essa chave, o ciphertext guardado aqui não abre nada.
-- Tabela fechada: sem grant para anon/authenticated; só a função
-- do servidor (service_role), depois de conferir sessão e papel
-- de Dono, lê/escreve. A tela só recebe titular, CNPJ mascarado
-- e validade — arquivo e senha nunca voltam para o cliente.

create table if not exists public.nfse_certificate (
  id                  int primary key check (id = 1),
  pfx_ciphertext      text not null,
  password_ciphertext text not null,
  subject             text not null default '',
  cnpj                text not null default '',
  issuer              text not null default '',
  valid_from          timestamptz,
  valid_to            timestamptz,
  chain_count         int not null default 0,
  chain_warning       text not null default '',
  installed_by        text not null default '',
  installed_at        timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

alter table public.nfse_certificate enable row level security;
revoke all on public.nfse_certificate from public, anon, authenticated;
grant all on public.nfse_certificate to service_role;
