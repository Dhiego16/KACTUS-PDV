export type Role = 'admin' | 'caixa' | 'tecnico';

export interface User {
  id: string;
  name: string;
  role: Role;
  /**
   * LEGADO — nunca mais usado para autenticar e nunca enviado à nuvem.
   * As senhas vivem só como hash scrypt na coleção `credentials/{userId}`,
   * gerenciada pelo servidor (api/change-pin.ts). O campo existe só para
   * que backups antigos e o seed antigo ainda carreguem; normalizeDB o
   * descarta e dbToDocs não o envia (ver store.ts e cloudSync.ts).
   */
  pin?: string;
}

export type OrderStatus =
  | 'Recebido'
  | 'Em análise'
  | 'Aguard. aprovação'
  | 'Em reparo'
  | 'Pronto'
  | 'Entregue';

export const ORDER_STATUSES: OrderStatus[] = [
  'Recebido',
  'Em análise',
  'Aguard. aprovação',
  'Em reparo',
  'Pronto',
  'Entregue',
];

export interface OrderPart {
  productId: string;
  name: string;
  price: number;
  qty: number;
  /** Custo da peça na época (30/12/2026, relatório do Dono): lançado
   * ao adicionar (produto do estoque grava o custo dele; serviço avulso
   * só o Dono lança). Ausente/null = custo desconhecido — o relatório
   * mostra cobertura, nunca inventa lucro. Não sai na impressão. */
  cost?: number | null;
}

/** Foto do aparelho na entrada da OS, comprimida no aparelho e
 * guardada dentro do documento da OS (ver src/photo.ts). Só a equipe
 * logada vê: nunca na consulta pública nem no WhatsApp automático. */
export interface OrderPhoto {
  id: string;
  dataUrl: string;
  createdAt: string;
}

export interface ServiceOrder {
  id: string;
  number: number;
  customerId: string;
  technicianId: string;
  deviceBrand: string;
  deviceModel: string;
  imei: string;
  devicePassword: string;
  defect: string;
  diagnosis: string;
  serviceDone: string;
  priority: 'Baixa' | 'Normal' | 'Alta' | 'Urgente';
  status: OrderStatus;
  /** Quando entrou no status atual (30/12/2026, OS parada). Ausente em
   * OS antiga: o painel usa entrada/previsão e rotula a base. */
  statusChangedAt?: string;
  /** OS original quando esta é retorno em garantia (30/12/2026). */
  warrantyOfOrderId?: string;
  /** Celular deixado com chip (31/12/2026): seleção obrigatória na
   * criação manual nova. null/ausente = não informado (OS antiga ou
   * vinda do SHOficina) — nunca trava edição nem sincronização. */
  hasChip?: boolean | null;
  /** Previsão de entrega: "YYYY-MM-DD" (só data, valores antigos) ou
   * "YYYY-MM-DDTHH:mm" (data + hora local, sem fuso — ver fmtExpectedDate,
   * quickExpectedDate e normalizeExpectedDate em store.ts). */
  expectedDate: string;
  /** LEGADO: mão de obra separada, extinta em 25/12/2026 (o preço da
   * peça/serviço já inclui). OS novas nascem com 0; valor positivo de OS
   * antiga continua somando no total para não mudar o valor histórico. */
  laborCost: number;
  discount: number;
  parts: OrderPart[];
  paid: boolean;
  paymentMethod: string;
  internalNotes: string;
  createdAt: string;
  /** Data em que a OS foi entregue ao cliente (ISO, '' enquanto não entregue). */
  deliveredAt: string;
  /** Fotos do aparelho na entrada (máx. 4, comprimidas). Ausente em OS antiga. */
  photos?: OrderPhoto[];
  /** Id da OS no SHOficina (importação de 29/12/2026). Chave de
   * idempotência: reimportar atualiza, não duplica. */
  legacyId?: string;
  /** Número original da OS no SHOficina, preservado como referência.
   * O campo `number` guarda esse mesmo número nas OS importadas. */
  legacyNumber?: number;
}

export interface Customer {
  id: string;
  name: string;
  phone: string;
  /** CPF/CNPJ opcional, formatado. '' ou ausente em cliente antigo.
   * Sai só na OS A4 impressa; nunca na consulta pública/WhatsApp. */
  cpf?: string;
  /** Endereço opcional (31/12/2026). '' ou ausente em cliente antigo. */
  address?: string;
  createdAt: string;
  /** Última vez que a loja chamou o cliente que sumiu (ISO). Sai da
   * lista de retorno por 90 dias. Ver src/dormant.ts. */
  lastContactedAt?: string;
  /** Id do cliente no SHOficina (importação de 29/12/2026). */
  legacyId?: string;
}

export interface Product {
  id: string;
  name: string;
  category: 'peca' | 'acessorio';
  cost: number;
  price: number;
  stock: number;
  minStock: number;
  /** Estoque alvo de reposição (lista de compras, 30/12/2026).
   * Ausente = padrão (dobro do mínimo). */
  targetStock?: number;
  /** Fornecedor (lista de compras agrupa por ele). Ausente = ''. */
  supplier?: string;
  /** Código de barras (EAN) para o bipador. '' quando não cadastrado.
   * O leitor USB/Bluetooth funciona como teclado: digita o código e
   * aperta Enter — o PDV usa isso para jogar o produto no carrinho. */
  barcode?: string;
  /** Id do produto no SHOficina (importação de 29/12/2026). */
  legacyId?: string;
  /** Cadastro do produto (idade para peça encalhada). Ausente = desconhecida. */
  createdAt?: string;
}

export interface SaleItem {
  productId: string | null;
  name: string;
  price: number;
  qty: number;
  /**
   * Id da OS que originou este item (só nos itens carregados por
   * "Cobrar OS" no PDV). Antes a OS era achada pelo nome do item
   * ("OS #N ..."), o que marcava como paga só a primeira OS do carrinho
   * (Fase 2, item 2b). Ver Pos.chargeOrder / Pos.finishSale.
   */
  orderId?: string;
  /** Id da assinatura renovada neste item (só na venda de renovação
   * gerada pela aba Assinaturas). */
  subscriptionId?: string;
  /** Baixa de conta a receber que originou este item. */
  receivableId?: string;
  /** Venda de aparelho vinculada ao recebimento. */
  deviceSaleId?: string;
}

export interface Sale {
  id: string;
  number: number;
  items: SaleItem[];
  subtotal: number;
  discount: number;
  total: number;
  paymentMethod: string;
  change: number;
  /**
   * Id da primeira OS cobrada nesta venda (compatibilidade: até a Fase 2
   * guardava o NÚMERO da OS como string; agora guarda o id — vendas
   * antigas têm o número resolvido para o id em normalizeDB, store.ts).
   */
  orderId: string | null;
  /**
   * Todas as OS cobradas nesta venda, na ordem em que entraram no
   * carrinho. `orderId` é sempre o primeiro da lista (ou null quando não
   * há OS). Antes só a primeira OS do carrinho era marcada como paga
   * (Fase 2, item 2b).
   */
  orderIds: string[];
  customerId: string | null;
  cashier: string;
  createdAt: string;
}

export interface Expense {
  id: string;
  description: string;
  amount: number;
  kind: 'despesa' | 'sangria' | 'suprimento';
  createdAt: string;
}

export interface CashSession {
  id: string;
  openedAt: string;
  closedAt: string | null;
  openingBalance: number;
  closingBalance: number | null;
  openedBy: string;
  closedBy: string | null;
}

export type NotificationStatus = 'pendente' | 'enviado' | 'descartado';

export interface Notification {
  id: string;
  /** 'os' (padrão, aviso de ordem de serviço) ou 'unitv' (aviso de
   * vencimento de assinatura, 29/12/2026). Ausente = OS. */
  kind?: 'os' | 'unitv';
  /** Lembrete manual enfileirado (OS parada/conta a receber): só sai
   * em horário comercial pelo enviador oficial. */
  reminderType?: 'os-parada' | 'conta-receber';
  receivableId?: string;
  installmentId?: string;
  /** Assinatura do aviso UniTV e o ciclo (vencimento) que o gerou:
   * se o vencimento mudar, o aviso pendente perde o sentido. */
  subscriptionId?: string;
  unitvStage?: 'vencendo' | 'hoje' | 'vencido';
  cycleExpiresAt?: string;
  /** Título na lista de avisos (UniTV). OS usa "OS #N". */
  title?: string;
  orderId: string;
  orderNumber: number;
  phone: string;
  message: string;
  status: NotificationStatus;
  createdAt: string;
  /** Quem criou o aviso (id/nome do usuário logado). Ausente nos avisos antigos. */
  createdBy?: { id: string; name: string };
  /** Como o aviso saiu: pelo gateway do PC da loja ou na mão. */
  sentVia?: 'automatico' | 'manual' | 'oficial';
  officialMessageId?: string;
  officialStatus?: 'aceito'|'enviado'|'entregue'|'lido'|'falhou';
  officialDeliveredAt?: string;
  officialReadAt?: string;
  officialError?: string;
  sentAt?: string;
  /** Último erro do envio automático (o aviso segue pendente). */
  autoError?: string;
  /** Reivindicação de envio (29/12/2026): PC/programinha que pegou
   * este aviso numa transação da nuvem antes de enviar, e até quando
   * vale. Dois PCs em corrida: só um reivindica, o outro não envia —
   * cliente nunca recebe duplicado de dois números. */
  claimBy?: string;
  claimNome?: string;
  claimAt?: string;
  claimUntil?: string;
}

export interface Settings {
  shopName: string;
  address: string;
  phone: string;
  /** CNPJ da loja, impresso no cabeçalho da OS em A4. Ausente em
   * configurações antigas — normalizeDB preenche o padrão da loja. */
  cnpj?: string;
  warrantyMonths: number;
  commissionPercent: number;
  /** Avisos automáticos do UniTV no WhatsApp (29/12/2026). Ausente =
   * ligado (pedido do dono); só o Dono desliga, na aba Assinaturas. */
  unitvWhatsappAuto?: boolean;
  /** Impressoras padrão da loja (29/12/2026): o Dono designa uma vez,
   * nas configurações, e vale para atendente e técnico — OS sempre na
   * A4, cupom sempre na térmica, sem escolher na hora. Nome exato da
   * impressora instalada no PC da loja. Ausente = ainda não designada
   * (impressão manual pelo navegador). Ver src/printers.ts. */
  printerOs?: string;
  printerCupom?: string;
  /** Enviador oficial do WhatsApp automático (29/12/2026): identidade
   * do programinha do PC designado pelo Dono. Só esse PC envia
   * automático; outro PC com programinha/WhatsApp diferente é
   * bloqueado. Ausente = ainda não designado (envio segue como
   * antes, com reivindicação atômica por aviso). Ver
   * src/whatsappSender.ts. */
  whatsappEnviadorId?: string;
  whatsappEnviadorNome?: string;
  whatsappEnviadorDesde?: string;
  /** Lista de compras salva do estoque (30/12/2026). Ver shopping.ts. */
  shoppingList?: import('./shopping').SavedShoppingList;
  /** Margem alvo (%) do relatório de margem baixa. Ausente = 30. */
  marginTargetPercent?: number;
  /** Configuração da NFS-e nacional (31/12/2026), sem segredo:
   * certificado/senha nunca moram aqui. Ver src/nfse.ts. */
  fiscal?: import('./fiscalConfig').FiscalConfig;
  /** WhatsApp oficial Meta, sem segredo e desligado por padrão. */
  whatsappOfficial?: import('./whatsappOfficial').WhatsappOfficialConfig;
  templates: Record<string, string>;
}

/** Grupo de modelos que compartilham a mesma capinha ou película.
 * `source: 'base'` é a referência que vem no sistema (não fica no DB);
 * `source: 'loja'` é cadastro manual confirmado no balcão, sincronizado
 * na coleção `compatibilities`. Ver src/compatibility.ts. */
export interface Compatibility {
  id: string;
  kind: 'capa' | 'pelicula';
  models: string[];
  /** alta = serve igual; media = serve com a ressalva da observação. */
  confidence: 'alta' | 'media';
  note: string;
  source: 'base' | 'loja';
  createdAt: string;
}

export type SubscriptionPlan = 'mensal' | 'trimestral' | 'anual';

/** Assinatura UniTV controlada pela loja (28/12/2026). O PDV NÃO entra
 * no painel de revenda nem guarda senha do cliente — só o usuário da
 * conta, o plano, o valor e o vencimento. Ver src/subscriptions.ts. */
export interface Subscription {
  id: string;
  /** Nome próprio do assinante UniTV — NÃO é cliente da assistência
   * (28/12/2026: os dois cadastros não se juntam). */
  name?: string;
  /** Telefone/WhatsApp próprio do assinante. */
  phone?: string;
  /** Legado: vínculo antigo com cliente da assistência. Não é mais
   * criado nem usado para casar cadastro; só leitura de registro velho. */
  customerId?: string;
  plan: SubscriptionPlan;
  price: number;
  /** Início do ciclo atual, "YYYY-MM-DD". */
  startedAt: string;
  /** Vencimento, "YYYY-MM-DD" (dia local de Brasília). */
  expiresAt: string;
  /** Usuário da conta no painel. Senha NUNCA é guardada. */
  username: string;
  createdAt: string;
  /** Última renovação conhecida (ISO): pelo PDV ou detectada na
   * importação automática do painel. Ausente se nunca renovou. */
  lastRenewedAt?: string;
  /** De onde veio a última renovação: 'pdv' = renovada aqui (com venda
   * no caixa); 'painel' = renovaram só no painel UniTV e a importação
   * automática detectou o vencimento maior (sem venda/caixa). */
  lastRenewalSource?: 'pdv' | 'painel';
}

/** Venda de aparelho (30/12/2026, desenho aprovado pelo dono): registro
 * próprio da aba Aparelhos, com documento A4 em 2 vias. A venda também
 * gera uma Sale normal no caixa (item "Aparelho <marca> <modelo> IMEI
 * <imei>", total = price) — `saleId` aponta para ela. IMEI é único
 * entre vendas de aparelho (índice no Supabase, só dígitos; ver
 * findDeviceSaleByImei em store.ts). Nome/telefone/CPF do comprador
 * ficam copiados aqui para o documento não depender do cadastro. */
export interface DeviceSale {
  id: string;
  number: number;
  customerId: string;
  customerName: string;
  customerPhone: string;
  /** CPF/CNPJ opcional do comprador, formatado. Ausente = não informado. */
  customerCpf?: string;
  deviceBrand: string;
  deviceModel: string;
  imei: string;
  condition: 'novo' | 'seminovo';
  price: number;
  paymentMethod: string;
  warrantyMonths: number;
  cashier: string;
  createdAt: string;
  /** Sale gerada no caixa por esta venda (null/ausente se não gerou). */
  saleId?: string | null;
  /** Venda importada do SHOficina (30/12/2026): chave legada
   * "<venda>:<item>" da sincronização automática. Ausente = venda
   * lançada direto no PDV. Importada nunca gera Sale/caixa. */
  legacyId?: string;
  /** Pendência de conferência do Dono (ex.: IMEI ausente/inválido/
   * duplicado na importação do SHOficina). Ausente = nada a conferir. */
  reviewNote?: string;
}

export type ReceivableSource = 'os' | 'venda' | 'aparelho' | 'manual';
export interface ReceivablePayment {
  id: string; amount: number; method: string; paidAt: string;
  saleId: string; cashier: string;
}
export interface ReceivableInstallment {
  id: string; number: number; amount: number; dueDate: string;
  paidAmount: number; payments: ReceivablePayment[];
}
export interface Receivable {
  id: string;
  customerId: string; customerName: string; customerPhone: string;
  sourceType: ReceivableSource; sourceId: string; sourceLabel: string;
  description: string; totalAmount: number;
  installments: ReceivableInstallment[];
  status: 'aberta' | 'parcial' | 'paga' | 'cancelada';
  createdAt: string; createdBy: string;
}

export interface CommissionRule {
  id: string; technicianId: string; technicianName: string;
  servicePercent: number; partPercent: number;
  effectiveFrom: string; createdAt: string;
}

export interface DB {
  users: User[];
  /** Assinaturas UniTV da loja (coleção `subscriptions`). */
  subscriptions: Subscription[];
  /** Vendas de aparelhos (coleção `deviceSales`). */
  deviceSales: DeviceSale[];
  receivables: Receivable[];
  commissionRules: CommissionRule[];
  /** Créditos restantes no painel de revenda (meta/panelCredits):
   * saldo lançado manualmente ao recarregar, e cada renovação no PDV
   * baixa sozinha (1 por mês do plano). Avisa quando baixa de 5. */
  panelCredits: number;
  /** Compatibilidades confirmadas na loja (cadastro manual). A base de
   * referência do sistema não mora aqui. Sobrevive à limpeza total:
   * é conhecimento da loja, não registro de venda/OS. */
  compatibilities: Compatibility[];
  customers: Customer[];
  products: Product[];
  orders: ServiceOrder[];
  sales: Sale[];
  expenses: Expense[];
  cashSessions: CashSession[];
  notifications: Notification[];
  settings: Settings;
  nextOrderNumber: number;
  nextSaleNumber: number;
  /** Próximo número de venda de aparelho (começa em 1; meta/counters,
   * como os outros contadores — reserva atômica na nuvem). */
  nextDeviceSaleNumber: number;
  /** Geração dos dados da loja. A limpeza total do Dono incrementa este
   * número na nuvem (meta/counters): aparelho com geração antiga descarta
   * a fila offline e aceita os contadores zerados, sem ressuscitar
   * registros apagados. Ausente em backup/local antigos = 0. */
  dataEpoch: number;
}
