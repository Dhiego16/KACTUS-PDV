-- Consulta pública de status da OS retirada (pedido do Dhiego em
-- 02/01/2027): o cliente não consulta mais o aparelho por link/tela
-- pública; a informação dele é só pelo WhatsApp da loja. A tela e a
-- rota /api/status saíram do código; aqui a RPC que devolvia os
-- dados públicos da OS é apagada para não ficar consulta aberta
-- por nenhum caminho. Avisos automáticos de status pelo WhatsApp
-- da loja não mudam.
drop function if exists public.public_order_status(int, text, text);
