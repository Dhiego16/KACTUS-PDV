-- Passkey por domínio (01/01/2027): a chave de acesso é amarrada ao
-- domínio (RP ID). Com a cópia de teste na Cloudflare
-- (kactus-pdv-teste.cj22233333.workers.dev) e um eventual domínio
-- definitivo, cada endereço tem o próprio cadastro e o servidor só
-- oferece/confere as chaves daquele domínio.
-- Linha antiga (cadastrada no domínio atual) vale como
-- kactus-pdv.vercel.app pelo padrão da coluna. O código filtra por
-- rp_id na aplicação e tolera a coluna ainda não existir, então esta
-- migration pode entrar antes ou depois do deploy do código; ela só
-- é obrigatória ANTES de cadastrar chave em domínio novo.
alter table public.passkey_credentials
  add column if not exists rp_id text not null default 'kactus-pdv.vercel.app';

update public.passkey_credentials
   set rp_id = 'kactus-pdv.vercel.app'
 where rp_id is null or rp_id = '';

create index if not exists passkey_credentials_user_rp_idx
  on public.passkey_credentials(user_id, rp_id)
  where revoked_at is null;

comment on column public.passkey_credentials.rp_id is
  'Domínio (RP ID WebAuthn) onde a chave foi cadastrada; passkey não funciona em outro domínio.';
