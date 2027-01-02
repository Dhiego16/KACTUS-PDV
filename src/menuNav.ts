/**
 * Régua do menu (remodelagem aprovada pelo Dhiego em 02/01/2027):
 * PC com barrinha lateral compacta (opção 2 da amostra: ícone e nome
 * pequeno embaixo) e celular com barrinha inferior flutuante
 * (amostra do celular: abas principais + “Mais” com o restante).
 * Cada login só enxerga as abas do seu acesso; a trava de verdade
 * continua no servidor.
 */
export type MenuTabId =
  | 'dashboard' | 'orders' | 'pos' | 'cash' | 'devices' | 'receivables'
  | 'stock' | 'customers' | 'compat' | 'subscriptions' | 'nfse' | 'notices';

export interface MenuTab {
  id: MenuTabId;
  /** Nome completo: título da tela e dica ao passar o mouse no PC. */
  label: string;
  /** Nome pequeno embaixo do ícone (PC compacto e barrinha do celular). */
  short: string;
  roles: string[];
}

/** Ordem do menu lateral do PC. */
export const MENU_TABS: MenuTab[] = [
  { id: 'dashboard', label: 'Painel do dono', short: 'Painel', roles: ['admin'] },
  { id: 'orders', label: 'Ordens de serviço', short: 'OS', roles: ['admin', 'caixa', 'tecnico'] },
  { id: 'pos', label: 'PDV — Caixa', short: 'PDV', roles: ['admin', 'caixa'] },
  { id: 'cash', label: 'Caixa do dia', short: 'Caixa', roles: ['admin', 'caixa'] },
  { id: 'devices', label: 'Venda de aparelho', short: 'Aparelho', roles: ['admin', 'caixa'] },
  { id: 'receivables', label: 'Contas a receber', short: 'Receber', roles: ['admin', 'caixa'] },
  { id: 'stock', label: 'Estoque', short: 'Estoque', roles: ['admin', 'caixa'] },
  { id: 'customers', label: 'Clientes', short: 'Clientes', roles: ['admin', 'caixa'] },
  { id: 'compat', label: 'Compatibilidade', short: 'Capas', roles: ['admin', 'caixa', 'tecnico'] },
  { id: 'subscriptions', label: 'Assinaturas', short: 'Assin.', roles: ['admin', 'caixa'] },
  { id: 'nfse', label: 'Notas fiscais', short: 'Notas', roles: ['admin', 'caixa'] },
  { id: 'notices', label: 'Avisos e configurações', short: 'Avisos', roles: ['admin', 'caixa', 'tecnico'] },
];

/**
 * Abas principais da barrinha do celular, nesta ordem
 * (Painel/OS/PDV/Caixa conforme o acesso); o restante vai ao “Mais”.
 */
export const BOTTOM_PRIORITY: MenuTabId[] = [
  'dashboard', 'orders', 'pos', 'cash', 'devices', 'receivables',
  'stock', 'customers', 'compat', 'subscriptions', 'nfse', 'notices',
];

export function visibleTabsForRole(role: string): MenuTab[] {
  return MENU_TABS.filter((t) => t.roles.includes(role));
}

/** Divide as abas do login entre barrinha do celular e o “Mais”. */
export function bottomTabsForRole(role: string): { main: MenuTab[]; more: MenuTab[] } {
  const visible = visibleTabsForRole(role);
  const ordered = BOTTOM_PRIORITY
    .map((id) => visible.find((t) => t.id === id))
    .filter((t): t is MenuTab => Boolean(t));
  return { main: ordered.slice(0, 4), more: ordered.slice(4) };
}
