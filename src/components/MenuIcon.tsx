import type { MenuTabId } from '../menuNav';

/**
 * Ícones do menu, no traço da amostra aprovada (02/01/2027):
 * linha fina, cantos redondos, sem emoji. Usados no menu compacto
 * do PC e na barrinha flutuante do celular.
 */
const PATHS: Record<MenuTabId | 'more' | 'logout', React.ReactNode> = {
  dashboard: (<><rect x="3" y="3" width="7" height="9" rx="1.5" /><rect x="14" y="3" width="7" height="5" rx="1.5" /><rect x="14" y="12" width="7" height="9" rx="1.5" /><rect x="3" y="16" width="7" height="5" rx="1.5" /></>),
  orders: <path d="M14.7 6.3a4.5 4.5 0 0 0-6 6L3 18l3 3 5.7-5.7a4.5 4.5 0 0 0 6-6L14 13l-3-3 3.7-3.7z" />,
  pos: (<><circle cx="9" cy="20" r="1.6" /><circle cx="17" cy="20" r="1.6" /><path d="M3 3h2l2.4 12.4a1.5 1.5 0 0 0 1.5 1.1h7.9a1.5 1.5 0 0 0 1.5-1.2L20 7H6" /></>),
  cash: (<><rect x="2.5" y="6" width="19" height="12" rx="2" /><circle cx="12" cy="12" r="2.6" /><path d="M6 12h.01M18 12h.01" /></>),
  devices: (<><rect x="7" y="2.5" width="10" height="19" rx="2" /><path d="M11 18.5h2" /></>),
  receivables: (<><path d="M4 3h16v18l-2.7-1.8L14.6 21l-2.6-1.8L9.4 21l-2.7-1.8L4 21z" /><path d="M8 8h8M8 12h8" /></>),
  stock: (<><path d="M12 3l9 4.5v9L12 21l-9-4.5v-9z" /><path d="M3 7.5l9 4.5 9-4.5M12 12v9" /></>),
  customers: (<><circle cx="9" cy="8" r="3.5" /><path d="M3 20c.6-3.4 3-5 6-5s5.4 1.6 6 5" /><path d="M16 5.2a3.5 3.5 0 0 1 0 5.9M18.5 15.4c1.4.7 2.3 2.1 2.6 4.1" /></>),
  compat: (<><path d="M12 3l9 5-9 5-9-5z" /><path d="M3 13l9 5 9-5" /></>),
  subscriptions: (<><path d="M20 12a8 8 0 1 1-2.3-5.6" /><path d="M20 3v4h-4" /></>),
  nfse: (<><path d="M6 2.5h9L19 6v15.5H6z" /><path d="M14.5 2.5V6.5H19M9 12h6M9 16h6" /></>),
  notices: (<><circle cx="12" cy="12" r="3.2" /><path d="M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3M5.5 5.5l2.1 2.1M16.4 16.4l2.1 2.1M18.5 5.5l-2.1 2.1M7.6 16.4l-2.1 2.1" /></>),
  more: <path d="M12 5v14M5 12h14" />,
  logout: (<><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><path d="M16 17l5-5-5-5M21 12H9" /></>),
};

export default function MenuIcon({ id, size = 21 }: { id: MenuTabId | 'more' | 'logout'; size?: number }) {
  return (
    <svg
      className="menu-icon"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={id === 'more' ? 2.4 : 1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {PATHS[id]}
    </svg>
  );
}
