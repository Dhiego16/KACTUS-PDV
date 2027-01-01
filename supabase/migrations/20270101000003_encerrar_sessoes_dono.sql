-- Encerrar sessões do Dono (01/01/2027): sai de TODOS os aparelhos,
-- inclusive o que apertou o botão. Além de revogar refresh tokens e
-- aparelhos confiáveis (lembrança de 30 dias), sobe o token_version:
-- o JWT de acesso ainda vigente nos outros aparelhos deixa de valer
-- na hora (RLS e APIs conferem pdv_token_version), sem esperar expirar.
-- Na volta, cada aparelho entra com PIN + Face ID de novo.
create or replace function public.auth_revoke_refresh_tokens(p_user_id text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  update private.credentials
     set token_version = token_version + 1, updated_at = now()
   where user_id = p_user_id;
  update private.refresh_tokens set revoked_at = now()
   where user_id = p_user_id and revoked_at is null;
  update private.trusted_devices set revoked_at = now()
   where user_id = p_user_id and revoked_at is null;
  return true;
end $$;

revoke all on function public.auth_revoke_refresh_tokens(text)
  from public, anon, authenticated;
grant execute on function public.auth_revoke_refresh_tokens(text)
  to service_role;
