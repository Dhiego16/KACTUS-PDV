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
  /** Grupo só para ordem e espacinho entre grupos, sem nome na tela. */
  group: 'atendimento' | 'loja' | 'financeira' | 'sistema';
}

/** Ordem agrupada aprovada em 02/01/2027: atendimento, loja,
 * financeira e sistema, só com espacinho entre grupos. */
export const MENU_TABS: MenuTab[] = [
  { id: 'orders', label: 'Ordens de serviço', short: 'OS', roles: ['admin', 'caixa', 'tecnico'], group: 'atendimento' },
  { id: 'pos', label: 'PDV — Caixa', short: 'PDV', roles: ['caixa'], group: 'atendimento' },
  { id: 'devices', label: 'Venda de aparelho', short: 'Aparelho', roles: ['caixa'], group: 'atendimento' },
  { id: 'customers', label: 'Clientes', short: 'Clientes', roles: ['admin', 'caixa'], group: 'atendimento' },
  { id: 'compat', label: 'Compatibilidade', short: 'Capas', roles: ['admin', 'caixa', 'tecnico'], group: 'atendimento' },
  { id: 'stock', label: 'Estoque', short: 'Estoque', roles: ['admin', 'caixa'], group: 'loja' },
  { id: 'subscriptions', label: 'Assinaturas', short: 'Assin.', roles: ['admin', 'caixa'], group: 'loja' },
  { id: 'dashboard', label: 'Painel do dono', short: 'Painel', roles: ['admin'], group: 'financeira' },
  { id: 'cash', label: 'Caixa do dia', short: 'Caixa', roles: ['admin', 'caixa'], group: 'financeira' },
  { id: 'receivables', label: 'Contas a receber', short: 'Receber', roles: ['admin', 'caixa'], group: 'financeira' },
  { id: 'nfse', label: 'Notas fiscais', short: 'Notas', roles: ['admin', 'caixa'], group: 'financeira' },
  { id: 'notices', label: 'Avisos e configurações', short: 'Avisos', roles: ['admin', 'caixa', 'tecnico'], group: 'sistema' },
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
  const main = ordered.slice(0, 4);
  // Barrinha igual; o “Mais” segue a ordem agrupada do menu.
  const more = visible.filter((t) => !main.includes(t));
  return { main, more };
}
