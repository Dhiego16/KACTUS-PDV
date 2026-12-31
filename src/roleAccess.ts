/**
 * Acesso por função (pedido do Dhiego em 31/12/2026): o Técnico só vê
 * Ordens de serviço, Compatibilidade e Configurações básicas (trocar a
 * própria senha). Nada de Avisos/mensagens automáticas, dados da loja,
 * estoque, financeiro, notas ou assinaturas. A trava de verdade fica no
 * servidor (migração 20261231000022); aqui é a régua da tela.
 */
export const TECNICO_TABS = ['orders', 'compat', 'notices'] as const;

export function tabAllowedForRole(tab: string, role: string): boolean {
  if (role !== 'tecnico') return true;
  return (TECNICO_TABS as readonly string[]).includes(tab);
}

/** Rótulo da aba 'notices': para o técnico é só Configurações básicas. */
export function tabLabelForRole(tab: string, label: string, role: string): string {
  if (tab === 'notices' && role === 'tecnico') return 'Configurações';
  return label;
}

export function shortTabLabelForRole(tab: string, label: string, role: string): string {
  if (tab === 'notices' && role === 'tecnico') return 'Config.';
  return label;
}
