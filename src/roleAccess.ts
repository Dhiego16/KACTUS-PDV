/**
 * Acesso por função:
 * - Técnico (31/12/2026): só Ordens de serviço, Compatibilidade e
 *   Configurações básicas (trocar a própria senha).
 * - Atendente (02/01/2027, pedido do Dhiego analisando o login dela):
 *   nas Configurações ela não vê avisos, não muda avisos/mensagens
 *   automáticas e não vê os Dados da loja completos — só troca a
 *   própria senha, igual ao técnico. A fila de avisos continua
 *   funcionando por baixo (envio automático no PC da loja), sem tela
 *   para ela; editar/descartar aviso e gravar configuração/dados da
 *   loja são barrados no servidor (migração 20270102000007).
 * A trava de verdade fica no servidor; aqui é a régua da tela.
 */
export const TECNICO_TABS = ['orders', 'compat', 'notices'] as const;

// Dono sem Venda nem Venda de aparelho (02/01/2027, pedido do
// Dhiego): as duas telas ficam só com a atendente. Os dados e os
// números continuam no Painel, fechamento e relatórios do Dono.
export const DONO_SEM_TABS = ['pos', 'devices'] as const;

export function tabAllowedForRole(tab: string, role: string): boolean {
  if (role === 'admin') return !(DONO_SEM_TABS as readonly string[]).includes(tab);
  if (role !== 'tecnico') return true;
  return (TECNICO_TABS as readonly string[]).includes(tab);
}

/** Quem cai na tela de Configurações básicas (só trocar a senha). */
export function settingsOnlyRole(role: string): boolean {
  return role === 'tecnico' || role === 'caixa';
}

/** Rótulo da aba 'notices': só o Dono vê "Avisos e configurações". */
export function tabLabelForRole(tab: string, label: string, role: string): string {
  if (tab === 'notices' && settingsOnlyRole(role)) return 'Configurações';
  return label;
}

export function shortTabLabelForRole(tab: string, label: string, role: string): string {
  if (tab === 'notices' && settingsOnlyRole(role)) return 'Config.';
  return label;
}
