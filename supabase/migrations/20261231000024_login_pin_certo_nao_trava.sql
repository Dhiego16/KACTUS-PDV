-- PIN certo não é falha (31/12/2026).
-- Dono com Face ID: PIN certo em aparelho novo devolve
-- requiresPasskey sem auth_record_login_success, então cada
-- tentativa certa somava em failed_attempts e queimava o rate
-- limit IP+usuário; repetindo (Face ID não concluindo na casca),
-- travava e a tela mostrava "usuário ou senha incorretos".
-- Correção sem enfraquecer: só PIN errado conta. PIN conferido
-- zera o contador de falhas e devolve o crédito do rate limit
-- do par IP+usuário. Adivinhar PIN continua travando em 5 e o
-- Face ID continua obrigatório em aparelho novo.
begin;

create or replace function public.auth_reset_login_attempts(p_user_id text)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  update private.credentials
     set failed_attempts = 0, locked_until = null, updated_at = now()
   where user_id = p_user_id and hash is not null and salt is not null;
end $$;

create or replace function private.rate_limit_refund(p_key text)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  update private.rate_limit_buckets
     set count = greatest(0, count - 1)
   where key = p_key;
end $$;

create or replace function public.refund_rate_limit(p_key text)
returns void language sql security definer set search_path = ''
as $$ select private.rate_limit_refund(p_key) $$;

revoke all on function public.auth_reset_login_attempts(text),
  public.refund_rate_limit(text)
  from public, anon, authenticated;
grant execute on function public.auth_reset_login_attempts(text),
  public.refund_rate_limit(text)
  to service_role;
revoke all on function private.rate_limit_refund(text)
  from public, anon, authenticated;

commit;
