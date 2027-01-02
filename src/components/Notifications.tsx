import { useEffect, useMemo, useState } from 'react';
import type { DB, OrderStatus, User } from '../types';
import { ORDER_STATUSES } from '../types';
import { fmtDateTime, normalizeDB, roleLabel, todayISO, uid, whatsappLink } from '../store';
import { clearedDB } from '../cloudSync';
import { getIdToken, lerHeartbeatWhatsapp } from '../cloud';
import { newPinError } from '../pinPolicy';
import { senderGate, senderOnline, type SenderHeartbeat } from '../whatsappSender';
import { alertPopup, confirmPopup } from '../popupQueue';
import {
  gatewayDefinirOficial, gatewayEnviar, gatewayEstadoEnvio, gatewayStatus,
  loadWhatsappConfig, saveWhatsappConfig, type GatewayStatus, type WhatsappLocalConfig,
} from '../whatsappLocal';
import { mergeShofImport, parseShofPacote, type ShofPacote } from '../shoficina';
import {
  shofSyncResolverConflito, shofSyncStatus, type ShofSyncStatus,
} from '../shoficinaSync';
import { unitvStatus, type UnitvStatus } from '../unitvSync';
import { normalizeFiscalConfig, type FiscalConfig } from '../fiscalConfig';
import NfseCertificate from './NfseCertificate';
import WhatsappOfficial from './WhatsappOfficial';
import PasskeyOwner from './PasskeyOwner';
import { normalizeWhatsappOfficialConfig, WHATSAPP_OFFICIAL_ENABLED } from '../whatsappOfficial';
import { ordenarAvisosPorData } from '../noticesOrder';
import {
  DEFAULT_UNITV_TEMPLATES, UNITV_STAGE_LABELS, unitvTemplateError,
  unitvTemplateFor, unitvTemplateKey, unitvTemplatePreview, type UnitvStage,
} from '../unitvNotices';
import {
  listPrinters, loadPrintAuto, printTestPage, programaDesatualizado, savePrintAuto, verificarAtualizacaoPrograma, versaoPrograma, VERSAO_MINIMA_PROGRAMA,
  type InstalledPrinter, type PrinterKind,
} from '../printers';

/** Chama POST /api/change-pin com o idToken do usuário logado. */
async function callChangePin(body: Record<string, unknown>): Promise<string | null> {
  const idToken = await getIdToken();
  if (!idToken) return 'Sessão expirada. Saia e entre novamente.';
  try {
    const res = await fetch('/api/change-pin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
      body: JSON.stringify({ ...body, backend: 'supabase' }),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    return res.ok ? null : data.error || 'O servidor recusou a operação.';
  } catch {
    return 'Não foi possível falar com o servidor.';
  }
}

export default function Notifications({
  db,
  update,
  user,
  onOwnerSessionsRevoked,
}: {
  db: DB;
  update: (fn: (d: DB) => void) => void;
  user: User;
  onOwnerSessionsRevoked?: () => void;
}) {
  const [tab, setTab] = useState<'avisos' | 'modelos' | 'unitv' | 'loja' | 'equipe'>('avisos');
  const [unitvTemplates, setUnitvTemplates] = useState<Record<UnitvStage, string>>(() => ({
    vencendo: unitvTemplateFor(db.settings.templates, 'vencendo'),
    hoje: unitvTemplateFor(db.settings.templates, 'hoje'),
    vencido: unitvTemplateFor(db.settings.templates, 'vencido'),
  }));
  const [editingId, setEditingId] = useState('');
  const [editingText, setEditingText] = useState('');
  const [shopName, setShopName] = useState(db.settings.shopName);
  const [address, setAddress] = useState(db.settings.address);
  const [phone, setPhone] = useState(db.settings.phone);
  const [cnpj, setCnpj] = useState(db.settings.cnpj || '');
  const [warranty, setWarranty] = useState(db.settings.warrantyMonths);
  const [commission, setCommission] = useState(db.settings.commissionPercent ?? 20);
  const [templates, setTemplates] = useState<Record<string, string>>(db.settings.templates);
  const [fiscal, setFiscal] = useState<FiscalConfig>(() => normalizeFiscalConfig(db.settings.fiscal));
  const [newUserName, setNewUserName] = useState('');
  const [newUserRole, setNewUserRole] = useState<'admin' | 'caixa' | 'tecnico'>('caixa');
  const [newUserPin, setNewUserPin] = useState('');
  // Senha digitada para trocar a senha de cada usuário (aba Equipe, admin).
  const [pinInputs, setPinInputs] = useState<Record<string, string>>({});
  const [resetting, setResetting] = useState(false);
  // Importação do SHOficina (só Dono): pacote escolhido + prévia.
  const [shofPacote, setShofPacote] = useState<ShofPacote | null>(null);
  const [shofImportando, setShofImportando] = useState(false);
  const shofPreview = useMemo(
    () => (shofPacote ? mergeShofImport(db, shofPacote) : null),
    [db, shofPacote],
  );
  // Sincronização automática do SHOficina (só Dono): estado vindo do
  // programinha local deste PC, com os conflitos para resolver.
  const [shofSync, setShofSync] = useState<ShofSyncStatus | null>(null);
  const [shofSyncErro, setShofSyncErro] = useState('');
  const [shofResolvendo, setShofResolvendo] = useState('');
  // Importação automática do UniTV (só Dono): estado vindo do mesmo
  // programinha local — última importação, resumo e erro.
  const [unitvSync, setUnitvSync] = useState<UnitvStatus | null>(null);
  const [unitvSyncErro, setUnitvSyncErro] = useState('');

  const pending = db.notifications.filter((n) => n.status === 'pendente');
  // WhatsApp automático pelo PC da loja: configuração só deste aparelho.
  const [waCfg, setWaCfg] = useState<WhatsappLocalConfig>(() => loadWhatsappConfig());
  const [waStatus, setWaStatus] = useState('');
  const [waTesteNumero, setWaTesteNumero] = useState('');
  // Um enviador só: identidade do programinha deste PC + sinal de vida
  // do enviador oficial na nuvem (atualiza a cada 5 min nesta tela).
  const [waGateway, setWaGateway] = useState<GatewayStatus | null>(null);
  const [waHeartbeat, setWaHeartbeat] = useState<SenderHeartbeat | null>(null);
  useEffect(() => {
    let vivo = true;
    async function atualizar() {
      const cfg = loadWhatsappConfig();
      if (cfg.chave) {
        try { const st = await gatewayStatus(cfg); if (vivo) setWaGateway(st); }
        catch { if (vivo) setWaGateway(null); }
      }
      const hb = await lerHeartbeatWhatsapp();
      if (vivo) setWaHeartbeat(hb);
    }
    void atualizar();
    const timer = setInterval(() => void atualizar(), 300000);
    return () => { vivo = false; clearInterval(timer); };
  }, []);

  async function designarEstePc() {
    if (user.role !== 'admin') {
      void alertPopup('Somente o dono (admin) pode designar o PC enviador oficial.');
      return;
    }
    try {
      const st = await gatewayStatus(waCfg);
      if (!st.pcId) {
        void alertPopup('O programinha deste PC ainda é a versão antiga, sem identidade. Atualize o programa no PC da loja e tente de novo.');
        return;
      }
      if (!await confirmPopup(
        `Usar este PC (${st.nomePc || 'PC da loja'}) como o único enviador automático do WhatsApp? Outro PC com programinha será bloqueado e não enviará nada.`,
        'Usar este PC como enviador',
      )) return;
      update((d) => {
        d.settings.whatsappEnviadorId = st.pcId;
        d.settings.whatsappEnviadorNome = st.nomePc || 'PC da loja';
        d.settings.whatsappEnviadorDesde = new Date().toISOString();
      });
      try { await gatewayDefinirOficial(waCfg, true); } catch { /* marcação local é reforço */ }
      setWaGateway({ ...st, oficial: true });
      void alertPopup('Pronto: este PC é o enviador oficial. Só ele manda os avisos automáticos.');
    } catch {
      void alertPopup('Não achei o programa neste PC. Abra o programinha (janela preta) neste PC e tente de novo.');
    }
  }

  function salvarWaCfg(cfg: WhatsappLocalConfig) {
    setWaCfg(cfg);
    saveWhatsappConfig(cfg);
  }

  async function testarWaConexao() {
    setWaStatus('Testando…');
    try {
      const st = await gatewayStatus(waCfg);
      setWaStatus(st.pareado
        ? (st.conectado ? `Conectado${st.numero ? ' no número ' + st.numero : ''}. Pronto para enviar.` : 'Pareado, mas reconectando. Aguarde um pouco.')
        : 'Programa no ar, mas ainda sem pareamento. Abra http://127.0.0.1:3333 no PC da loja e escaneie o QR com o WhatsApp da loja.');
    } catch {
      setWaStatus('Não achei o programa neste PC. Confira se ele está aberto (janela preta) e se a chave está certa.');
    }
  }

  async function enviarWaTeste() {
    if (!waTesteNumero.trim()) { void alertPopup('Digite o seu número para receber o teste.'); return; }
    setWaStatus('Enviando teste…');
    try {
      const id = 'teste-' + Date.now();
      let estado = await gatewayEnviar(waCfg, {
        id, phone: waTesteNumero,
        message: 'Teste do WhatsApp automático da Kactu\'s: se chegou, está funcionando.',
      });
      for (let i = 0; estado === 'fila' && i < 20; i++) {
        await new Promise((r) => setTimeout(r, 3000));
        estado = (await gatewayEstadoEnvio(waCfg, id)) || 'fila';
      }
      setWaStatus(estado === 'enviado' ? 'Teste enviado. Confira no seu WhatsApp.' : 'Teste ficou na fila do PC. Confira o programa e o pareamento.');
    } catch {
      setWaStatus('Não consegui falar com o programa neste PC. Confira se ele está aberto e a chave está certa.');
    }
  }
  // Impressoras da loja (só Dono designa; vale para atendente e técnico):
  // nomes salvos nas configurações da loja; automático é por aparelho.
  const [printerOs, setPrinterOs] = useState(db.settings.printerOs || '');
  const [printerCupom, setPrinterCupom] = useState(db.settings.printerCupom || '');
  const [installedPrinters, setInstalledPrinters] = useState<InstalledPrinter[]>([]);
  const [printerStatus, setPrinterStatus] = useState('');
  const [printAuto, setPrintAuto] = useState<boolean>(() => loadPrintAuto());
  const [testingPrinter, setTestingPrinter] = useState<PrinterKind | ''>('');

  async function buscarImpressoras() {
    setPrinterStatus('Buscando as impressoras instaladas neste PC…');
    try {
      const lista = await listPrinters(waCfg);
      setInstalledPrinters(lista);
      const versao = versaoPrograma();
      const avisoVersao = programaDesatualizado()
        ? ` ATENÇÃO: o programinha rodando neste PC é a versão ${versao || 'antiga (sem carimbo)'}; baixe o zip ${VERSAO_MINIMA_PROGRAMA} ou mais novo do Drive, substitua sem apagar gateway\\dados nem config.json, feche a janela preta antiga e abra o iniciar.bat de novo.`
        : ` Programinha versão ${versao}.`;
      setPrinterStatus((lista.length
        ? `${lista.length} impressora(s) neste PC. Escolha a da OS (A4) e a do cupom (térmica) e salve.`
        : 'O programa respondeu, mas não achou impressora instalada neste PC.') + avisoVersao);
    } catch {
      setInstalledPrinters([]);
      setPrinterStatus('Não achei o programa neste PC (janela preta fechada ou chave errada). Abra o programa no PC da loja e busque de novo — ou digite o nome exato da impressora como reserva.');
    }
  }

  const [verificandoAtualizacao, setVerificandoAtualizacao] = useState(false);
  async function verificarAtualizacaoAgora() {
    setVerificandoAtualizacao(true);
    setPrinterStatus('Conferindo se saiu versão nova do programinha…');
    try {
      const r = await verificarAtualizacaoPrograma(waCfg);
      setPrinterStatus(r.detalhe.charAt(0).toUpperCase() + r.detalhe.slice(1) + (r.estado === 'pronta' ? ' Depois que ele reiniciar, toque em "Buscar impressoras neste PC" para conferir a versão nova.' : ''));
    } catch (e) {
      setPrinterStatus(`Não consegui verificar a atualização: ${e instanceof Error ? e.message : 'programa do PC sem resposta'}.`);
    } finally {
      setVerificandoAtualizacao(false);
    }
  }

  async function testarImpressora(kind: PrinterKind) {
    const nome = (kind === 'os' ? printerOs : printerCupom).trim();
    if (!nome) { void alertPopup('Escolha ou digite a impressora antes de testar.'); return; }
    setTestingPrinter(kind);
    setPrinterStatus(`Mandando a página de teste para ${nome}…`);
    try {
      await printTestPage(waCfg, kind, nome, db.settings.shopName);
      setPrinterStatus(`Teste enviado para ${nome} (programinha versão ${versaoPrograma() || 'antiga'}). Confira se a folha saiu nela.`);
    } catch (e) {
      setPrinterStatus(`Não consegui testar: ${e instanceof Error ? e.message : 'programa do PC sem resposta'}.`);
    } finally {
      setTestingPrinter('');
    }
  }

  function salvarImpressoras() {
    if (user.role !== 'admin') {
      void alertPopup('Somente o dono (admin) pode designar as impressoras da loja.');
      return;
    }
    update((d) => {
      d.settings.printerOs = printerOs.trim() || undefined;
      d.settings.printerCupom = printerCupom.trim() || undefined;
    });
    savePrintAuto(printAuto);
    void alertPopup('Impressoras salvas. OS sai na A4 designada e cupom na térmica designada, para atendente e técnico, sem escolher na hora.');
  }

  const isAdmin = user.role === 'admin';

  function saveSettings() {
    // As regras do Firestore só deixam o admin escrever em meta/settings:
    // sem esta trava, caixa/técnico clicariam em Salvar e a escrita seria
    // negada (e o diff ficaria retentando na fila). Modelos de mensagem
    // fazem parte das configurações, então valem a mesma regra.
    if (!isAdmin) {
      void alertPopup('Somente o dono (admin) pode alterar as configurações da loja.');
      return;
    }
    update((d) => {
      d.settings.shopName = shopName;
      d.settings.address = address;
      d.settings.phone = phone;
      d.settings.cnpj = cnpj;
      d.settings.warrantyMonths = warranty;
      d.settings.commissionPercent = commission;
      d.settings.templates = templates;
      d.settings.fiscal = normalizeFiscalConfig(fiscal);
    });
    alertPopup('Dados da loja e modelos salvos.');
  }

  // Modelos das mensagens automáticas do UniTV (02/01/2027): só o
  // Dono edita; valem para os avisos novos a partir do salvamento e
  // sincronizam entre aparelhos (settings.templates).
  function saveUnitvTemplates() {
    if (!isAdmin) {
      void alertPopup('Somente o dono (admin) pode alterar as mensagens do UniTV.');
      return;
    }
    for (const stage of Object.keys(unitvTemplates) as UnitvStage[]) {
      const erro = unitvTemplateError(unitvTemplates[stage]);
      if (erro) {
        void alertPopup(`${UNITV_STAGE_LABELS[stage]}: ${erro}`);
        return;
      }
    }
    update((d) => {
      for (const stage of Object.keys(unitvTemplates) as UnitvStage[]) {
        d.settings.templates[unitvTemplateKey(stage)] = unitvTemplates[stage].trim();
      }
    });
    alertPopup('Mensagens do UniTV salvas. Valem para os avisos novos.');
  }

  function exportBackup() {
    const blob = new Blob([JSON.stringify(db, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kactus-pdv-backup-${todayISO()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function importBackup(file: File) {
    if (!isAdmin) {
      void alertPopup('Somente o dono (admin) pode importar backup.');
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!parsed || !parsed.users || !parsed.settings) throw new Error('formato inválido');
        // Backup de antes da limpeza total não volta: importar ressuscitaria
        // os registros apagados e a numeração antiga.
        const backupEpoch = typeof parsed.dataEpoch === 'number' ? parsed.dataEpoch : 0;
        if (backupEpoch !== (db.dataEpoch ?? 0)) {
          await alertPopup('Este backup é de outra geração dos dados da loja (de antes ou depois de uma limpeza) e não pode ser importado, para não trazer de volta registros apagados nem travar este aparelho.');
          return;
        }
        if (!(await confirmPopup('Importar o backup vai SUBSTITUIR todos os dados atuais deste aparelho (OS, vendas, estoque, clientes). Continuar?', 'Importar backup'))) return;
        const normalized = normalizeDB(parsed);
        update((d) => {
          Object.assign(d, normalized);
        });
        await alertPopup('Backup importado. A página vai recarregar.');
        window.location.reload();
      } catch {
        await alertPopup('Arquivo de backup inválido.');
      }
    };
    reader.readAsText(file);
  }


  function escolherPacoteShof(file: File) {
    if (!isAdmin) {
      void alertPopup('Somente o dono (admin) pode importar do SHOficina.');
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const pacote = parseShofPacote(JSON.parse(String(reader.result)));
        if (!pacote) throw new Error('formato inválido');
        setShofPacote(pacote);
      } catch {
        setShofPacote(null);
        await alertPopup('Arquivo inválido. Escolha o pacote de importação do SHOficina (pacote-shoficina.json).');
      }
    };
    reader.readAsText(file);
  }

  async function importarShof() {
    if (!isAdmin || !shofPacote || !shofPreview || shofImportando) return;
    const st = shofPreview.stats;
    const ok = await confirmPopup(
      `Importar do SHOficina? Entram só clientes, OS e vendas de aparelho de 01/01/2026 em diante: ${st.clientesNovos} cliente(s) novo(s), ${st.osNovas} OS e ${st.aparelhosNovos} venda(s) de aparelho como histórico (sem venda comum, sem estoque/produtos e sem mexer no caixa). Um backup do PDV atual baixa antes de gravar. Reimportar depois não duplica.`,
      'Importar do SHOficina',
    );
    if (!ok) return;
    setShofImportando(true);
    try {
      exportBackup();
      const result = mergeShofImport(db, shofPacote);
      update((d) => {
        d.customers = result.customers;
        d.products = result.products;
        d.orders = result.orders;
        d.deviceSales = result.deviceSales;
        d.nextDeviceSaleNumber = Math.max(d.nextDeviceSaleNumber || 1, result.nextDeviceSaleNumber);
      });
      setShofPacote(null);
      await alertPopup(
        `Importação gravada neste aparelho: ${result.stats.clientesNovos} cliente(s), ${result.stats.osNovas} OS e ${result.stats.aparelhosNovos} venda(s) de aparelho de 2026 em diante. AGUARDE o selo da nuvem voltar para \"sincronizado\" antes de fechar esta aba — enquanto ele mostrar \"enviando\", os dados ainda estão subindo. Depois confira uma OS recente na tela de Ordens de Serviço.`,
      );
    } finally {
      setShofImportando(false);
    }
  }

  const shofSyncConfigurado = waCfg.ativo && !!waCfg.chave;

  async function carregarShofSync() {
    const cfg = loadWhatsappConfig();
    if (!cfg.ativo || !cfg.chave) {
      setShofSync(null); setShofSyncErro('');
      setUnitvSync(null); setUnitvSyncErro('');
      return;
    }
    try {
      setShofSync(await shofSyncStatus(cfg));
      setShofSyncErro('');
    } catch {
      setShofSync(null);
      setShofSyncErro('Não achei o programa neste PC. Confira se ele está aberto (janela preta) e se a chave está certa.');
    }
    try {
      setUnitvSync(await unitvStatus(cfg));
      setUnitvSyncErro('');
    } catch (e) {
      setUnitvSync(null);
      setUnitvSyncErro(
        e instanceof Error && e.message.includes('importação automática do UniTV')
          ? e.message
          : 'Não achei o programa neste PC. Confira se ele está aberto (janela preta) e se a chave está certa.',
      );
    }
  }

  // Estado da sincronização automática: carrega ao abrir Dados da loja
  // e atualiza de minuto em minuto enquanto o Dono estiver na tela.
  useEffect(() => {
    if (tab !== 'loja' || !isAdmin) return;
    void carregarShofSync();
    const timer = setInterval(() => void carregarShofSync(), 60000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, isAdmin, waCfg.ativo, waCfg.chave, waCfg.endereco]);

  async function resolverConflitoShof(chave: string, rotulo: string, decisao: 'pdv' | 'shoficina') {
    if (!isAdmin || shofResolvendo) return;
    if (decisao === 'shoficina' && !await confirmPopup(
      `Usar o do SHOficina em "${rotulo}"? Na próxima sincronização, o registro do sistema antigo substitui o que está no PDV.`,
      'Usar o do SHOficina',
    )) return;
    setShofResolvendo(chave);
    try {
      await shofSyncResolverConflito(loadWhatsappConfig(), chave, decisao);
      await carregarShofSync();
    } catch {
      setShofSyncErro('Não consegui resolver agora. Confira se o programa está aberto neste PC e tente de novo.');
    } finally {
      setShofResolvendo('');
    }
  }

  // Criar usuário: o doc vai SEM senha (o cliente nunca guarda PIN);
  // a senha inicial é definida no servidor via /api/change-pin (admin).
  async function addUser(e: React.FormEvent) {
    e.preventDefault();
    if (!isAdmin) return;
    const pinErr = newPinError(newUserPin);
    if (!newUserName.trim() || pinErr) { void alertPopup(pinErr || 'Informe o nome do usuário.'); return; }
    const id = uid();
    update((d) => { d.users.push({ id, name: newUserName.trim(), role: newUserRole }); });
    const err = await callChangePin({ userId: id, newPin: newUserPin });
    if (err) {
      void alertPopup(`Usuário criado, mas a senha inicial NÃO foi definida (${err}). Defina a senha na tabela abaixo.`);
    }
    setNewUserName(''); setNewUserPin('');
  }

  async function changeUserPin(u: User) {
    const v = (pinInputs[u.id] || '').trim();
    const pinErr = newPinError(v);
    if (pinErr) { void alertPopup(pinErr); return; }
    const err = await callChangePin({ userId: u.id, newPin: v });
    if (err) {
      void alertPopup(`Não foi possível trocar a senha: ${err}`);
      return;
    }
    setPinInputs((p) => ({ ...p, [u.id]: '' }));
    void alertPopup(`Senha de ${u.name} trocada.`);
  }

  async function deleteUser(u: User) {
    if (!(await confirmPopup(`Excluir ${u.name} da equipe? Essa pessoa perde o acesso ao PDV.`, 'Excluir usuário'))) return;
    update((d) => { d.users = d.users.filter((y) => y.id !== u.id); });
    // Apaga também as credenciais no servidor, senão o login continuaria
    // existindo mesmo sem o usuário na lista.
    const err = await callChangePin({ userId: u.id, deleteCredentials: true });
    if (err) void alertPopup(`Usuário excluído da lista, mas as credenciais NÃO foram apagadas (${err}). Avise o dono.`);
  }

  // Limpeza total (só Dono): apaga os dados da loja na nuvem e neste
  // aparelho, zera a numeração e preserva equipe, senhas e configurações.
  // O servidor incrementa a geração dos dados, então outro aparelho não
  // ressuscita registro apagado nem restaura a numeração antiga.
  async function resetStoreData() {
    if (!isAdmin || resetting) return;
    const total =
      db.customers.length + db.products.length + db.orders.length +
      db.sales.length + db.expenses.length + db.cashSessions.length +
      db.notifications.length;
    const ok = await confirmPopup(
      `Apagar TODOS os dados da loja? Vão sair ${db.orders.length} OS, ${db.sales.length} venda(s), ${db.customers.length} cliente(s), ${db.products.length} produto(s) e ${db.notifications.length} aviso(s) e ${db.subscriptions.length} assinatura(s) (${total} registros), na nuvem e nos aparelhos. A numeração recomeça: próxima OS #1001 e próxima venda #5001. Equipe, senhas e configurações da loja ficam. Faça backup antes se quiser guardar uma cópia. Não use o PDV em outro aparelho durante a limpeza.`,
      'Apagar todos os dados',
    );
    if (!ok) return;
    setResetting(true);
    try {
      const idToken = await getIdToken();
      if (!idToken) {
        await alertPopup('Sessão expirada. Saia e entre novamente.');
        return;
      }
      const res = await fetch('/api/reset-data', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
        body: JSON.stringify({ confirm: 'APAGAR_TODOS_OS_DADOS', backend: 'supabase' }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        dataEpoch?: number;
        remaining?: Record<string, number>;
      };
      if (!res.ok || typeof data.dataEpoch !== 'number') {
        await alertPopup(data.error || 'O servidor recusou a limpeza. Confira as contagens na tela antes de tentar de novo.');
        return;
      }
      const epoch = data.dataEpoch;
      update((d) => {
        Object.assign(d, clearedDB(d, epoch));
      });
      const left = Object.values(data.remaining || {}).reduce((a, b) => a + b, 0);
      await alertPopup(
        left === 0
          ? 'Dados da loja apagados e numeração zerada: próxima OS #1001 e próxima venda #5001. Equipe, senhas e configurações foram mantidas.'
          : 'A limpeza rodou, mas ainda restaram registros na nuvem. Confira a tela e tente de novo se precisar.',
      );
    } catch {
      await alertPopup('Não foi possível falar com o servidor. A limpeza pode ter sido parcial: confira as contagens na tela e, se ainda houver registros, tente de novo.');
    } finally {
      setResetting(false);
    }
  }

  return (
    <div>
      <h1>Avisos e configurações</h1>
      <p className="subtitle">Mensagens de WhatsApp, modelos, dados da loja e equipe.</p>
      <div className="toolbar">
        <button className={tab === 'avisos' ? 'btn' : 'btn ghost'} onClick={() => setTab('avisos')}>Avisos {pending.length > 0 && `(${pending.length})`}</button>
        <button className={tab === 'modelos' ? 'btn' : 'btn ghost'} onClick={() => setTab('modelos')}>Mensagens automáticas</button>
        {user.role === 'admin' && (
          <button className={tab === 'unitv' ? 'btn' : 'btn ghost'} onClick={() => setTab('unitv')}>Mensagens UniTV</button>
        )}
        <button className={tab === 'loja' ? 'btn' : 'btn ghost'} onClick={() => setTab('loja')}>Dados da loja</button>
        <button className={tab === 'equipe' ? 'btn' : 'btn ghost'} onClick={() => setTab('equipe')}>Equipe</button>
      </div>

      {tab === 'avisos' && (
        <div className="panel">
          <h2>Avisos de WhatsApp</h2>
          <div className="notice">
            O sistema monta o aviso sozinho quando uma OS é aberta ou muda de status, quando uma OS recente cai pela sincronização do SHOficina já com status (aguardando aprovação, em reparo, pronto — um aviso por status, só OS recente, em horário comercial seg–sáb 8h–19h), e também os avisos de vencimento do UniTV (vencendo em 3 dias, vencendo hoje e vencido há 1 dia, em horário comercial). Com o WhatsApp automático ligado neste PC, ele sai sozinho; senão, o envio é com um toque — clique em “Enviar no WhatsApp”, confira a mensagem e toque em enviar no WhatsApp. Depois marque como enviado aqui.
          </div>
          <div style={{ border: '1px solid var(--line)', borderRadius: 10, padding: 14, marginBottom: 12 }}>
            <strong>WhatsApp automático (programa no PC da loja)</strong>
            <p className="small" style={{ margin: '8px 0' }}>
              Com o programinha aberto e pareado neste PC, os avisos pendentes saem sozinhos pelo WhatsApp da loja.
              Se o PC estiver desligado, o aviso fica pendente e o botão manual continua valendo. A chave fica só neste aparelho.
            </p>
            <div className="toolbar" style={{ marginBottom: 8 }}>
              <input value={waCfg.endereco} onChange={(e) => salvarWaCfg({ ...waCfg, endereco: e.target.value })} style={{ width: 210 }} aria-label="Endereço do programa no PC" />
              <input value={waCfg.chave} onChange={(e) => salvarWaCfg({ ...waCfg, chave: e.target.value.trim() })} placeholder="Chave do programa (config.json)" style={{ width: 260 }} aria-label="Chave do programa no PC" />
              <button className="btn secondary" onClick={() => void testarWaConexao()}>Testar conexão</button>
            </div>
            <div className="toolbar" style={{ marginBottom: 8 }}>
              <input value={waTesteNumero} onChange={(e) => setWaTesteNumero(e.target.value)} placeholder="Seu número para o teste" style={{ width: 210 }} aria-label="Número para teste" />
              <button className="btn secondary" onClick={() => void enviarWaTeste()}>Enviar teste para mim</button>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input type="checkbox" checked={waCfg.ativo} onChange={(e) => salvarWaCfg({ ...waCfg, ativo: e.target.checked })} />
                Enviar avisos automaticamente neste PC
              </label>
            </div>
            {waStatus && <p className="small" style={{ margin: 0 }}>{waStatus}</p>}
            <div style={{ borderTop: '1px solid var(--line)', marginTop: 12, paddingTop: 12 }}>
              <strong>Enviador oficial (um PC só)</strong>
              {db.settings.whatsappEnviadorId ? (
                <p className="small" style={{ margin: '8px 0' }}>
                  Quem envia os avisos automáticos é o PC <strong>{db.settings.whatsappEnviadorNome || 'designado'}</strong>
                  {db.settings.whatsappEnviadorDesde ? `, designado em ${fmtDateTime(db.settings.whatsappEnviadorDesde)}` : ''}.
                  {' '}{senderOnline(waHeartbeat, Date.now()) && waHeartbeat?.pcId === db.settings.whatsappEnviadorId
                    ? `Online agora${waHeartbeat.desde ? ` desde ${fmtDateTime(waHeartbeat.desde)}` : ''}${waHeartbeat.numero ? `, no número ${waHeartbeat.numero}` : ''}.`
                    : 'Sem sinal de vida recente — confira se o programinha está aberto nesse PC.'}
                  {' '}Outro PC com programinha é bloqueado e não envia nada, para o cliente nunca receber duplicado de dois números.
                </p>
              ) : (
                <p className="small" style={{ margin: '8px 0' }}>
                  Nenhum PC designado ainda. Designe o PC da loja como enviador oficial: assim, se outro PC tiver o programinha com outro WhatsApp, ele é bloqueado e o cliente não recebe a mensagem duplicada.
                </p>
              )}
              {waHeartbeat?.bloqueadoAt && (
                <p className="small" style={{ margin: '8px 0', color: 'var(--danger, #b42318)' }}>
                  Atenção: o PC {waHeartbeat.bloqueadoNome || 'sem nome'} tentou enviar em {fmtDateTime(waHeartbeat.bloqueadoAt)} e foi bloqueado por não ser o enviador oficial. Nada saiu dele.
                </p>
              )}
              {waGateway?.pcId && senderGate(db.settings.whatsappEnviadorId, waGateway.pcId).motivo === 'outro-pc' && (
                <p className="small" style={{ margin: '8px 0', color: 'var(--danger, #b42318)' }}>
                  Este PC ({waGateway.nomePc || 'sem nome'}) não é o enviador oficial: os avisos automáticos não saem daqui.
                </p>
              )}
              {waGateway && !waGateway.pcId && (
                <p className="small" style={{ margin: '8px 0' }}>
                  O programinha deste PC ainda é a versão antiga. Atualize o programa no PC da loja para valer a trava de um enviador só.
                </p>
              )}
              {user.role === 'admin' && (
                <button className="btn secondary" onClick={() => void designarEstePc()}>
                  Usar este PC como enviador oficial
                </button>
              )}
            </div>
          </div>
          {db.notifications.length === 0 && <p className="muted">Nenhum aviso gerado ainda. Abra uma OS ou mude o status de uma OS existente.</p>}
          {ordenarAvisosPorData(db.notifications).map((n) => (
            <div key={n.id} style={{ border: '1px solid var(--line)', borderRadius: 10, padding: 14, marginBottom: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                <strong>{n.kind === 'unitv' ? (n.title || 'UniTV') : `OS #${n.orderNumber}`} — {n.phone || 'cliente sem telefone (aviso interno)'}</strong>
                <span className={n.status === 'pendente' ? 'pill amber' : n.status === 'enviado' ? 'pill green' : 'pill gray'}>{n.status}{n.sentVia === 'automatico' ? ' · automático' : n.sentVia === 'oficial' ? ` · oficial${n.officialStatus ? `/${n.officialStatus}` : ''}` : ''}</span>
              </div>
              <p className="small" style={{ margin: '8px 0' }}>{fmtDateTime(n.createdAt)}{n.createdBy?.id === 'shoficina' ? ' · via sincronização do SHOficina' : ''}{n.autoError && n.status === 'pendente' ? ` — ${n.autoError}` : ''}</p>
              {editingId === n.id ? (
                <textarea rows={3} value={editingText} onChange={(e) => setEditingText(e.target.value)} style={{ width: '100%', padding: 10, borderRadius: 8, border: '1px solid var(--line)' }} />
              ) : (
                <p style={{ whiteSpace: 'pre-wrap', margin: '8px 0' }}>{n.message}</p>
              )}
              <div className="toolbar" style={{ marginBottom: 0 }}>
                {editingId === n.id ? (
                  <button className="btn" onClick={() => { update((d) => { const x = d.notifications.find((y) => y.id === n.id); if (x) x.message = editingText; }); setEditingId(''); }}>Salvar texto</button>
                ) : (
                  <button className="btn secondary" onClick={() => { setEditingId(n.id); setEditingText(n.message); }}>Editar texto</button>
                )}
                {n.phone && <a className="btn" href={whatsappLink(n.phone, editingId === n.id ? editingText : n.message)} target="_blank" rel="noreferrer">Enviar no WhatsApp</a>}
                {n.status === 'pendente' && (
                  <>
                    <button className="btn success" onClick={() => update((d) => { const x = d.notifications.find((y) => y.id === n.id); if (x) { x.status = 'enviado'; x.sentVia = 'manual'; x.sentAt = new Date().toISOString(); } })}>Marcar como enviado</button>
                    <button className="btn ghost" onClick={async () => { if (await confirmPopup(`Descartar ${n.kind === 'unitv' ? 'este aviso do UniTV' : `o aviso da OS #${n.orderNumber}`}? Ele sai da lista de pendentes e não será enviado ao cliente.`, 'Descartar aviso')) update((d) => { const x = d.notifications.find((y) => y.id === n.id); if (x) x.status = 'descartado'; }); }}>Descartar</button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === 'modelos' && (
        <div className="panel">
          <h2>Modelos de mensagem</h2>
          <p className="muted">Variáveis disponíveis: {'{nome}'} {'{aparelho}'} {'{os}'} {'{status}'} {'{valor}'} {'{previsao}'} {'{garantia}'} {'{loja}'} {'{endereco}'} {'{whatsapp}'} — {'{garantia}'} é a garantia da loja em meses (ex.: “3 meses”).</p>
          {ORDER_STATUSES.map((s: OrderStatus) => (
            <div className="field" key={s}>
              <label>{s}</label>
              <textarea rows={2} value={templates[s] || ''} onChange={(e) => setTemplates({ ...templates, [s]: e.target.value })} />
            </div>
          ))}
          <button className="btn" onClick={saveSettings} disabled={!isAdmin}>Salvar modelos e dados da loja</button>
          {!isAdmin && <p className="muted small">Somente o dono (admin) pode alterar os modelos e os dados da loja.</p>}
        </div>
      )}

      {tab === 'unitv' && user.role === 'admin' && (
        <div className="panel">
          <h2>Mensagens automáticas do UniTV</h2>
          <p className="muted">
            Edite o texto que sai sozinho no WhatsApp da loja. Variáveis que você pode usar:{' '}
            {'{nome}'} é o primeiro nome do assinante, {'{plano}'} é mensal/trimestral/anual,{' '}
            {'{valor}'} é o preço (para sair em negrito, deixe entre asteriscos: *{'{valor}'}*),{' '}
            {'{vencimento}'} é a frase no tempo certo (venceu ontem, vence hoje, vence amanhã,
            vence em 04/01/2027), {'{data}'} é só a data do vencimento e {'{loja}'} é o nome da loja.
            Usuário e senha nunca vão na mensagem. O que você salvar vale para os avisos novos.
          </p>
          {(Object.keys(UNITV_STAGE_LABELS) as UnitvStage[]).map((stage) => {
            const exemplo = db.subscriptions[0];
            const erro = unitvTemplateError(unitvTemplates[stage]);
            return (
              <div className="field" key={stage}>
                <label>{UNITV_STAGE_LABELS[stage]}</label>
                <textarea
                  rows={3}
                  value={unitvTemplates[stage]}
                  onChange={(e) => setUnitvTemplates({ ...unitvTemplates, [stage]: e.target.value })}
                />
                {erro ? (
                  <p className="small" style={{ color: 'var(--danger, #b42318)', margin: '6px 0' }}>{erro}</p>
                ) : (
                  <p className="small" style={{ margin: '6px 0' }}>
                    Prévia: {unitvTemplatePreview(
                      unitvTemplates[stage], stage, db.settings.shopName,
                      exemplo?.name ? { name: exemplo.name, plan: exemplo.plan, price: exemplo.price } : undefined,
                    )}
                  </p>
                )}
                <button
                  className="btn ghost"
                  onClick={() => setUnitvTemplates({ ...unitvTemplates, [stage]: DEFAULT_UNITV_TEMPLATES[stage] })}
                >
                  Voltar ao padrão
                </button>
              </div>
            );
          })}
          <button className="btn" onClick={saveUnitvTemplates}>Salvar mensagens do UniTV</button>
        </div>
      )}

      {tab === 'loja' && (
        <div className="panel">
          <h2>Dados da loja</h2>
          <p className="muted">Esses dados aparecem no cabeçalho, no cupom/OS impresso e nas mensagens de WhatsApp.</p>
          <div className="field"><label>Nome da loja</label><input value={shopName} onChange={(e) => setShopName(e.target.value)} /></div>
          <div className="field"><label>Endereço</label><input value={address} onChange={(e) => setAddress(e.target.value)} /></div>
          <div className="grid-2">
            <div className="field"><label>WhatsApp da loja</label><input value={phone} onChange={(e) => setPhone(e.target.value)} /></div>
            <div className="field"><label>CNPJ (sai no cabeçalho da OS em A4)</label><input value={cnpj} onChange={(e) => setCnpj(e.target.value)} placeholder="00.000.000/0001-00" /></div>
          </div>
          <div className="field"><label>Garantia padrão (meses)</label><input type="number" min={0} value={warranty} onChange={(e) => setWarranty(Number(e.target.value))} /></div>
          <div className="field"><label>Comissão do técnico (% do serviço já lançado nas OS pagas e entregues)</label><input type="number" min={0} max={100} value={commission} onChange={(e) => setCommission(Number(e.target.value))} /></div>
          <button className="btn" onClick={saveSettings} disabled={!isAdmin}>Salvar dados da loja</button>
          {!isAdmin && <p className="muted small">Somente o dono (admin) pode alterar os dados da loja.</p>}
        </div>
      )}


      {tab === 'loja' && isAdmin && (
        <div className="panel">
          <h2>Programa do PC da loja (Windows)</h2>
          <p className="muted">
            Um programa só: abre a janela do PDV com WhatsApp, impressoras, SHOficina e UniTV
            rodando escondidos dentro, sem janela preta e sem precisar do PWA no PC.
            Ao instalar, ele migra a sessão e as configurações do programinha antigo.
          </p>
          <a
            className="btn"
            href="https://github.com/Dhiego16/KACTUS-PDV/releases/download/kactus-local-v1.0.9/KactusLocal-Setup-1.0.9.exe"
            rel="noreferrer"
          >
            Baixar instalador para Windows
          </a>
          <p className="muted small">
            No PC da loja, baixe e clique duas vezes. Se o Windows mostrar o aviso azul,
            toque em “Mais informações” e depois em “Executar assim mesmo”.
          </p>
        </div>
      )}

      {tab === 'loja' && isAdmin && <PasskeyOwner onSessionsRevoked={onOwnerSessionsRevoked} />}

      {tab === 'loja' && isAdmin && WHATSAPP_OFFICIAL_ENABLED && (
        <WhatsappOfficial
          config={normalizeWhatsappOfficialConfig(db.settings.whatsappOfficial)}
          osThisMonth={db.orders.filter((o) => o.createdAt?.slice(0, 7) === todayISO().slice(0, 7)).length}
          subscriptions={db.subscriptions.length}
          save={(cfg) => update((d) => { d.settings.whatsappOfficial = cfg; })}
        />
      )}


      {tab === 'loja' && isAdmin && (
        <div className="panel">
          <h2>Nota fiscal de serviço (NFS-e nacional)</h2>
          <p className="muted">
            Emissão direto no padrão nacional, sem mensalidade. Comece em <strong>homologação</strong>
            (teste, sem validade fiscal). O certificado A1 é instalado só aqui, pelo formulário
            seguro abaixo — nunca pelo chat. Sem certificado instalado e sem a sua
            conferência marcada abaixo, o botão na OS explica o que falta e não emite.
          </p>
          <NfseCertificate />
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 12 }}>
            <input type="checkbox" checked={fiscal.enabled} onChange={(e) => setFiscal({ ...fiscal, enabled: e.target.checked })} />
            Ligar a emissão de NFS-e na OS
          </label>
          <div className="grid-2">
            <div className="field"><label>Ambiente</label>
              <select value={fiscal.environment} onChange={(e) => setFiscal({ ...fiscal, environment: e.target.value as FiscalConfig['environment'] })}>
                <option value="homologacao">Homologação (teste)</option>
                <option value="producao">Produção (vale como nota)</option>
              </select>
            </div>
            <div className="field"><label>Regime tributário</label>
              <select value={fiscal.regime} onChange={(e) => setFiscal({ ...fiscal, regime: e.target.value as FiscalConfig['regime'], crt: e.target.value === 'simples' ? '1' : e.target.value === 'mei' ? '4' : e.target.value === 'normal' ? '3' : '' })}>
                <option value="">— conferir na nota/emissor —</option>
                <option value="simples">Simples Nacional (ME/EPP)</option>
                <option value="mei">MEI</option>
                <option value="normal">Regime normal</option>
              </select>
            </div>
            <div className="field"><label>Inscrição municipal (opcional — deixar em branco)</label>
              <input value={fiscal.municipalRegistration} onChange={(e) => setFiscal({ ...fiscal, municipalRegistration: e.target.value })} placeholder="Em branco: a nota real da loja saiu sem inscrição municipal" />
            </div>
            <div className="field"><label>Código de tributação nacional</label>
              <input value={fiscal.nationalCode} onChange={(e) => setFiscal({ ...fiscal, nationalCode: e.target.value })} placeholder="140201 = assistência técnica (nota real da loja)" />
            </div>
            <div className="field"><label>Código municipal da DPS, 3 dígitos (se exigido)</label>
              <input value={fiscal.municipalCode} onChange={(e) => setFiscal({ ...fiscal, municipalCode: e.target.value })} placeholder="Em branco: 140201 é o nacional, não repetir aqui" />
            </div>
            <div className="field"><label>% efetivo aplicado (Simples, varia por competência)</label>
              <input type="number" min={0} max={100} step="0.01" value={fiscal.issRate} onChange={(e) => setFiscal({ ...fiscal, issRate: Number(e.target.value) })} />
            </div>
            <div className="field"><label>% aproximado total de tributos (Simples)</label>
              <input type="number" min={0} max={100} step="0.01" value={fiscal.totalTaxPercent || ''} onChange={(e) => setFiscal({ ...fiscal, totalTaxPercent: Number(e.target.value) })} placeholder="2,09% na nota real da loja" />
            </div>
            <div className="field"><label>Apuração do Simples</label>
              <select value={fiscal.simplesApuracao} onChange={(e) => setFiscal({ ...fiscal, simplesApuracao: Number(e.target.value) })}>
                <option value={1}>Federais e ISS pelo Simples (comum)</option>
                <option value={2}>Federais pelo Simples, ISS fora</option>
                <option value={3}>Federais e ISS fora do Simples</option>
              </select>
            </div>
            <div className="field"><label>Série da DPS no PDV</label>
              <input type="number" min={1} max={49999} value={fiscal.series} onChange={(e) => setFiscal({ ...fiscal, series: Number(e.target.value) })} />
            </div>
            <div className="field"><label>Próximo número da DPS nesta série do PDV</label>
              <input type="number" min={1} value={fiscal.firstDpsNumber} onChange={(e) => setFiscal({ ...fiscal, firstDpsNumber: Number(e.target.value) })} />
            </div>
            <div className="field"><label>NBS</label>
              <input value={fiscal.nbs} onChange={(e) => setFiscal({ ...fiscal, nbs: e.target.value })} placeholder="120017000 na nota real da loja" />
            </div>
            <div className="field"><label>IBS/CBS 2027</label>
              <select value={fiscal.ibsCbsMode} onChange={(e) => setFiscal({ ...fiscal, ibsCbsMode: e.target.value as FiscalConfig['ibsCbsMode'] })}>
                <option value="auto">Automático em 01/03/2027 (Simples)</option>
                <option value="manual">Ligado já (testar em homologação)</option>
                <option value="off">Desligado</option>
              </select>
            </div>
            <div className="field"><label>CST IBS/CBS</label>
              <input value={fiscal.ibsCbsCst} onChange={(e) => setFiscal({ ...fiscal, ibsCbsCst: e.target.value })} placeholder="000 = tributação integral" />
            </div>
            <div className="field"><label>cClassTrib IBS/CBS</label>
              <input value={fiscal.ibsCbsClassTrib} onChange={(e) => setFiscal({ ...fiscal, ibsCbsClassTrib: e.target.value })} placeholder="000001 = tributada integralmente" />
            </div>
            <div className="field"><label>cIndOp IBS/CBS</label>
              <input value={fiscal.ibsCbsIndOp} onChange={(e) => setFiscal({ ...fiscal, ibsCbsIndOp: e.target.value })} placeholder="050101 = serviço na loja" />
            </div>
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
            <input type="checkbox" checked={fiscal.simplesCashBasis} onChange={(e) => setFiscal({ ...fiscal, simplesCashBasis: e.target.checked })} />
            Simples apurado pelo regime de caixa (como na nota real da loja)
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
            <input type="checkbox" checked={fiscal.sendIssRate} onChange={(e) => setFiscal({ ...fiscal, sendIssRate: e.target.checked })} />
            Enviar a alíquota do ISS dentro da DPS (normalmente desligado: o município parametrizado já fornece; só ligar se a Sefin pedir)
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
            <input type="checkbox" checked={fiscal.accountantConfirmed} onChange={(e) => setFiscal({ ...fiscal, accountantConfirmed: e.target.checked })} />
            Conferi código, regime e alíquotas na nota da loja e no Emissor Nacional
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 12 }}>
            <input type="checkbox" checked={fiscal.productionUnlocked} onChange={(e) => setFiscal({ ...fiscal, productionUnlocked: e.target.checked })} />
            Liberar produção (além disso, a trava do servidor precisa ser ligada)
          </label>
          <button className="btn" onClick={saveSettings}>Salvar nota fiscal</button>
          <p className="muted small">
            Pré-preenchido da nota real da loja de 30/11/2026: Simples Nacional ME/EPP, regime de caixa,
            código nacional 140201 (assistência técnica), NBS 120017000 e 2,09% — o mesmo percentual
            dos totais aproximados de tributos da nota real e da alíquota na tela do Emissor Nacional,
            já pré-preenchido no % total acima. Esse percentual não é ISS fixo: no Simples pode variar
            com faixa/receita, então revise os dois campos se a faixa mudar. A nota real saiu pelo sistema
            municipal na série 70000, faixa do emissor web; o PDV emite por API em série própria de
            1 a 49999, por isso a série aqui não é 70000 e o próximo número é o desta série do PDV,
            sem misturar com a numeração do emissor web. Desde 15/12/2026 Senador Canedo autoriza
            NFS-e exclusivamente no ambiente nacional, então a emissão direta daqui é o caminho certo.
          </p>
        </div>
      )}

      {tab === 'loja' && isAdmin && (
        <div className="panel">
          <h2>Impressoras da loja</h2>
          <p className="muted">
            Designe uma vez e fica gravado para atendente e técnico: a OS sai sempre na impressora A4
            e o cupom sempre na térmica, sem ninguém escolher na hora de imprimir. Quem imprime direto
            na designada é o mesmo programinha do PC da loja (o do WhatsApp automático), com a mesma chave.
            Se ele estiver desligado, a impressão volta para o jeito manual pelo navegador.
          </p>
          <div className="toolbar">
            <button className="btn secondary" onClick={() => void buscarImpressoras()}>
              Buscar impressoras neste PC
            </button>
            <button className="btn secondary" disabled={verificandoAtualizacao} onClick={() => void verificarAtualizacaoAgora()}>
              {verificandoAtualizacao ? 'Verificando…' : 'Verificar atualização agora'}
            </button>
          </div>
          <div className="grid-2">
            <div className="field">
              <label>Impressora da OS (A4)</label>
              {installedPrinters.length > 0 ? (
                <select value={printerOs} onChange={(e) => setPrinterOs(e.target.value)}>
                  <option value="">— escolher —</option>
                  {installedPrinters.map((p) => (
                    <option key={p.nome} value={p.nome}>{p.nome}{p.padrao ? ' (padrão do Windows)' : ''}</option>
                  ))}
                  {printerOs && !installedPrinters.some((p) => p.nome === printerOs) && (
                    <option value={printerOs}>{printerOs} (salva)</option>
                  )}
                </select>
              ) : (
                <input value={printerOs} onChange={(e) => setPrinterOs(e.target.value)} placeholder="Nome exato da impressora A4" />
              )}
              <button className="btn secondary" style={{ marginTop: 8 }} disabled={testingPrinter !== ''} onClick={() => void testarImpressora('os')}>
                {testingPrinter === 'os' ? 'Testando…' : 'Testar impressora da OS'}
              </button>
            </div>
            <div className="field">
              <label>Impressora do cupom (térmica)</label>
              {installedPrinters.length > 0 ? (
                <select value={printerCupom} onChange={(e) => setPrinterCupom(e.target.value)}>
                  <option value="">— escolher —</option>
                  {installedPrinters.map((p) => (
                    <option key={p.nome} value={p.nome}>{p.nome}{p.padrao ? ' (padrão do Windows)' : ''}</option>
                  ))}
                  {printerCupom && !installedPrinters.some((p) => p.nome === printerCupom) && (
                    <option value={printerCupom}>{printerCupom} (salva)</option>
                  )}
                </select>
              ) : (
                <input value={printerCupom} onChange={(e) => setPrinterCupom(e.target.value)} placeholder="Nome exato da impressora térmica" />
              )}
              <button className="btn secondary" style={{ marginTop: 8 }} disabled={testingPrinter !== ''} onClick={() => void testarImpressora('cupom')}>
                {testingPrinter === 'cupom' ? 'Testando…' : 'Testar impressora do cupom'}
              </button>
            </div>
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 12 }}>
            <input type="checkbox" checked={printAuto} onChange={(e) => setPrintAuto(e.target.checked)} />
            Imprimir automático neste PC (sem janela de escolher impressora)
          </label>
          <button className="btn" onClick={salvarImpressoras}>Salvar impressoras</button>
          {printerStatus && <p className="small" style={{ marginTop: 10 }}>{printerStatus}</p>}
          <p className="muted small">
            O programinha se atualiza sozinho: confere ao abrir e a cada 15 minutos. O botão
            "Verificar atualização agora" força a conferência na hora, quando avisarmos que saiu correção.
            A chave do programa é a mesma do WhatsApp automático (aba Avisos, neste aparelho).
            No celular o automático não liga: lá continua a impressão manual.
          </p>
        </div>
      )}

      {tab === 'loja' && (
        <div className="panel">
          <h2>Backup dos dados</h2>
          <p className="muted">Os dados ficam salvos só neste navegador. Faça backup regularmente e guarde o arquivo em outro lugar (pendrive, Drive, outro PC).</p>
          <div className="toolbar">
            <button className="btn secondary" onClick={exportBackup}>Exportar backup (JSON)</button>
            {isAdmin ? (
              <label className="btn secondary" style={{ cursor: 'pointer' }}>
                Importar backup
                <input type="file" accept="application/json,.json" style={{ display: 'none' }} onChange={(e) => { const f = e.target.files?.[0]; if (f) importBackup(f); e.target.value = ''; }} />
              </label>
            ) : (
              <span className="muted small">Importar backup: somente o dono (admin).</span>
            )}
          </div>
          <p className="muted small">{db.orders.length} OS • {db.sales.length} venda(s) • {db.customers.length} cliente(s) • {db.products.length} produto(s) neste aparelho.</p>
        </div>
      )}


      {tab === 'loja' && isAdmin && (
        <div className="panel">
          <h2>Importar do SHOficina</h2>
          <p className="muted">
            Traz só clientes, OS e vendas de aparelho de 01/01/2026 em diante do sistema
            antigo, como histórico, sem venda comum, sem estoque/produtos e sem mexer no
            caixa. Cliente antigo só entra se tiver OS ou aparelho de 2026 em diante no
            pacote; cliente novo entra mesmo sem OS. Escolha o
            pacote de importação, confira a prévia e só então grave. Reimportar o mesmo pacote
            atualiza sem duplicar.
          </p>
          <div className="toolbar">
            <label className="btn secondary" style={{ cursor: 'pointer' }}>
              Escolher pacote do SHOficina
              <input type="file" accept="application/json,.json" style={{ display: 'none' }} onChange={(e) => { const f = e.target.files?.[0]; if (f) escolherPacoteShof(f); e.target.value = ''; }} />
            </label>
          </div>
          {shofPacote && shofPreview && (
            <div>
              <p className="small">
                Prévia do pacote ({shofPacote.origem}), já no filtro de 2026 em diante:{' '}
                {shofPreview.stats.clientesNovos} cliente(s) novo(s),{' '}
                {shofPreview.stats.clientesAtualizados} atualizado(s), {shofPreview.stats.clientesMesclados} duplicado(s) mesclado(s);{' '}
                {shofPreview.stats.osNovas} OS nova(s), {shofPreview.stats.osAtualizadas} atualizada(s) —{' '}
                {shofPreview.stats.osAbertasRecentes} aberta(s) recente(s) aguardando autorização e{' '}
                {shofPreview.stats.osArquivadas} antiga(s) sem saída entrando arquivada(s).
                Produto/estoque do pacote é ignorado.
              </p>
              <div className="toolbar" style={{ marginTop: 10 }}>
                <button className="btn" onClick={() => void importarShof()} disabled={shofImportando}>
                  {shofImportando ? 'Importando…' : 'Baixar backup e importar'}
                </button>
                <button className="btn ghost" onClick={() => setShofPacote(null)} disabled={shofImportando}>Cancelar</button>
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'loja' && isAdmin && (
        <div className="panel">
          <h2>Sincronização automática do SHOficina</h2>
          {!shofSyncConfigurado ? (
            <p className="muted">
              Roda no PC da loja, com o programinha ligado (o mesmo do WhatsApp automático):
              ele vigia os backups do SHOficina e o PDV traz sozinho só clientes, OS e
              vendas de aparelho de 01/01/2026 em diante que são novos ou mudaram no
              sistema antigo (sem venda comum e sem estoque/produtos), sem apagar nem
              sobrescrever lançamento feito aqui.
              Neste aparelho o programinha não está configurado — configure o endereço e a
              chave na aba Avisos, no PC da loja.
            </p>
          ) : (
            <div>
              <p className="muted">
                O programinha deste PC vigia os backups do SHOficina e o PDV traz sozinho só
                clientes, OS e vendas de aparelho de 01/01/2026 em diante que são novos ou
                mudaram no sistema antigo, sem apagar nem sobrescrever lançamento feito
                aqui. Sem venda comum e sem estoque/produtos: OS e aparelho sincronizados
                são histórico e não mexem no caixa.
              </p>
              {shofSyncErro && <p className="small" style={{ color: 'var(--danger, #b42318)' }}>{shofSyncErro}</p>}
              {shofSync && (
                <div>
                  <p className="small" style={{ margin: '8px 0' }}>
                    Pasta vigiada: <strong>{shofSync.pasta}</strong>
                    {shofSync.arquivo ? <> • backup atual: <strong>{shofSync.arquivo}</strong></> : null}
                    <br />
                    Último backup: {shofSync.ultimoBackupEm ? fmtDateTime(shofSync.ultimoBackupEm) : 'nenhum lido ainda'}
                    {' • '}Última sincronização: {shofSync.ultimaSincronizacaoEm ? fmtDateTime(shofSync.ultimaSincronizacaoEm) : 'nenhuma ainda'}
                    {shofSync.pendente ? ' • há backup novo aguardando a próxima sincronização' : ''}
                  </p>
                  {shofSync.ultimoResumo && (
                    <p className="small" style={{ margin: '8px 0' }}>
                      Na última: {shofSync.ultimoResumo.clientesNovos} cliente(s) novo(s) e{' '}
                      {shofSync.ultimoResumo.clientesAtualizados} atualizado(s);{' '}
                      {shofSync.ultimoResumo.osNovas} OS nova(s) e{' '}
                      {shofSync.ultimoResumo.osAtualizadas} atualizada(s);{' '}
                      {shofSync.ultimoResumo.aparelhosNovos ?? 0} aparelho(s) novo(s) e{' '}
                      {shofSync.ultimoResumo.aparelhosAtualizados ?? 0} atualizado(s)
                      {(shofSync.ultimoResumo.aparelhosConferir ?? 0) > 0
                        ? ` (${shofSync.ultimoResumo.aparelhosConferir} para conferir na aba Venda de aparelho, busca “conferir”)`
                        : ''};{' '}
                      {shofSync.ultimoResumo.conflitos} conflito(s)
                      {(shofSync.ultimoResumo.avisosOs ?? 0) > 0
                        ? `; ${shofSync.ultimoResumo.avisosOs} aviso(s) de WhatsApp ao cliente gerado(s) (aba Avisos)`
                        : ''}.
                    </p>
                  )}
                  {shofSync.erro && (
                    <p className="small" style={{ color: 'var(--danger, #b42318)' }}>
                      O programa avisou um problema: {shofSync.erro}
                    </p>
                  )}
                  {shofSync.conflitos.length > 0 && (
                    <div style={{ marginTop: 12 }}>
                      <strong>Conflitos para resolver ({shofSync.conflitos.length})</strong>
                      <p className="small" style={{ margin: '8px 0' }}>
                        Estes registros mudaram dos dois lados (ou já estavam diferentes no PDV).
                        O PDV foi mantido. Escolha registro a registro qual vale, ou mantenha
                        todos do PDV de uma vez (não apaga dado nenhum).
                      </p>
                      <div className="toolbar" style={{ marginBottom: 12 }}>
                        <button
                          className="btn secondary"
                          disabled={shofResolvendo !== ''}
                          onClick={() => void resolverConflitoShof('*', 'todos', 'pdv')}
                        >
                          Manter todos do PDV ({shofSync.conflitos.length})
                        </button>
                      </div>
                      {shofSync.conflitos.length > 50 && (
                        <p className="small" style={{ margin: '8px 0' }}>
                          Mostrando os 50 primeiros de {shofSync.conflitos.length}.
                        </p>
                      )}
                      {shofSync.conflitos.slice(0, 50).map((c) => (
                        <div key={c.chave} style={{ border: '1px solid var(--line)', borderRadius: 10, padding: 14, marginBottom: 12 }}>
                          <strong>
                            {c.tipo === 'cliente' ? 'Cliente' : c.tipo === 'produto' ? 'Produto' : 'OS'}: {c.rotulo}
                          </strong>
                          <p className="small" style={{ margin: '8px 0' }}>{c.detalhe}</p>
                          <div className="toolbar" style={{ marginBottom: 0 }}>
                            <button
                              className="btn secondary"
                              disabled={shofResolvendo !== ''}
                              onClick={() => void resolverConflitoShof(c.chave, c.rotulo, 'pdv')}
                            >
                              Manter o do PDV
                            </button>
                            <button
                              className="btn secondary"
                              disabled={shofResolvendo !== ''}
                              onClick={() => void resolverConflitoShof(c.chave, c.rotulo, 'shoficina')}
                            >
                              Usar o do SHOficina
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <div className="toolbar" style={{ marginTop: 10 }}>
                <button className="btn secondary" onClick={() => void carregarShofSync()}>
                  Atualizar estado
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'loja' && isAdmin && (
        <div className="panel">
          <h2>Importação automática do UniTV</h2>
          {!shofSyncConfigurado ? (
            <p className="muted">
              Roda no PC da loja, com o programinha ligado (o mesmo do WhatsApp automático):
              ele vigia a pasta Downloads e, quando a exportação do painel UniTV cai lá, o PDV
              importa sozinho os assinantes — sem duplicar, sem apagar quem sumiu da exportação
              e sem senha. Neste aparelho o programinha não está configurado — configure o
              endereço e a chave na aba Avisos, no PC da loja.
            </p>
          ) : (
            <div>
              <p className="muted">
                O programinha deste PC vigia a pasta Downloads: exportou a lista de contas do
                painel e o arquivo caiu em Downloads, o PDV importa sozinho em até um minuto.
                Assinante novo entra, quem já existe atualiza nome/telefone/vencimento e ninguém
                é apagado. Se o vencimento vier maior que o do PDV (renovaram só no painel),
                marca renovado com origem “veio do painel”, sem lançar venda/caixa, e manda a
                confirmação no WhatsApp uma vez por vencimento. Senha nunca é importada e
                assinante UniTV não mistura com cliente da assistência.
              </p>
              {unitvSyncErro && <p className="small" style={{ color: 'var(--danger, #b42318)' }}>{unitvSyncErro}</p>}
              {unitvSync && (
                <div>
                  <p className="small" style={{ margin: '8px 0' }}>
                    {unitvSync.pasta ? <>Pasta vigiada: <strong>{unitvSync.pasta}</strong></> : 'Pasta vigiada: Downloads'}
                    {unitvSync.arquivo ? <> • último arquivo: <strong>{unitvSync.arquivo}</strong></> : ' • nenhum arquivo lido ainda'}
                    <br />
                    Última importação: {unitvSync.ultimaImportacaoEm ? fmtDateTime(unitvSync.ultimaImportacaoEm) : 'nenhuma ainda'}
                    {unitvSync.pendente ? ' • há arquivo novo aguardando a próxima importação' : ''}
                  </p>
                  {unitvSync.ultimoResumo && (
                    <p className="small" style={{ margin: '8px 0' }}>
                      Na última: {unitvSync.ultimoResumo.novos} assinante(s) novo(s),{' '}
                      {unitvSync.ultimoResumo.atualizados} atualizado(s) de{' '}
                      {unitvSync.ultimoResumo.total} no arquivo
                      {unitvSync.ultimoResumo.renovadosDoPainel > 0
                        ? `; ${unitvSync.ultimoResumo.renovadosDoPainel} renovação(ões) detectada(s) vinda(s) do painel (sem venda/caixa)`
                        : ''}.
                    </p>
                  )}
                  {unitvSync.erro && (
                    <p className="small" style={{ color: 'var(--danger, #b42318)' }}>
                      O programa avisou um problema: {unitvSync.erro}
                    </p>
                  )}
                </div>
              )}
              <div className="toolbar" style={{ marginTop: 10 }}>
                <button className="btn secondary" onClick={() => void carregarShofSync()}>
                  Atualizar estado
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'loja' && isAdmin && (
        <div className="panel">
          <h2>Apagar dados da loja</h2>
          <p className="muted">
            Apaga clientes, produtos, OS, vendas, despesas, caixa e avisos na nuvem e nos aparelhos,
            e recomeça a numeração (próxima OS #1001, próxima venda #5001).
            Equipe, senhas e configurações da loja são mantidas. Exporte o backup antes se quiser guardar uma cópia.
          </p>
          <p className="muted small">
            Hoje: {db.orders.length} OS • {db.sales.length} venda(s) • {db.customers.length} cliente(s) • {db.products.length} produto(s) • {db.notifications.length} aviso(s).
          </p>
          <button className="btn danger" onClick={() => void resetStoreData()} disabled={resetting}>
            {resetting ? 'Apagando…' : 'Apagar todos os dados e zerar a numeração'}
          </button>
        </div>
      )}

      {tab === 'equipe' && (
        <div className="panel">
          <h2>Equipe</h2>
          <p className="muted">As senhas não ficam mais salvas no banco: ficam só como código secreto no servidor, e só o dono (admin) pode definir ou trocar a senha de alguém. Senha fraca ou óbvia (sequência, repetida) é recusada; quem ainda usa uma é obrigado a trocar ao entrar. {user.role !== 'admin' && 'Somente o dono (admin) pode gerenciar a equipe.'}</p>
          <table className="data">
            <thead><tr><th>Nome</th><th>Perfil</th><th>Nova senha</th><th></th></tr></thead>
            <tbody>
              {db.users.map((u: User) => (
                <tr key={u.id}>
                  <td><strong>{u.name}</strong></td>
                  <td>{roleLabel(u.role)}</td>
                  <td>
                    <input type="password" placeholder="Nova senha (mín. 4 dígitos)" value={pinInputs[u.id] || ''} style={{ width: 170, padding: '6px 8px', border: '1px solid var(--line)', borderRadius: 6 }}
                      disabled={user.role !== 'admin'}
                      onChange={(e) => setPinInputs((p) => ({ ...p, [u.id]: e.target.value }))} />
                    {user.role === 'admin' && (
                      <button className="btn secondary" style={{ marginLeft: 8 }} onClick={() => void changeUserPin(u)}>Definir senha</button>
                    )}
                  </td>
                  <td>{user.role === 'admin' && db.users.length > 1 && <button className="link-btn" onClick={() => void deleteUser(u)}>Excluir</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {user.role === 'admin' && (
            <form onSubmit={(e) => void addUser(e)} style={{ marginTop: 16 }}>
              <h3>Adicionar pessoa</h3>
              <div className="toolbar">
                <input placeholder="Nome" value={newUserName} onChange={(e) => setNewUserName(e.target.value)} />
                <select value={newUserRole} onChange={(e) => setNewUserRole(e.target.value as 'admin' | 'caixa' | 'tecnico')}>
                  <option value="caixa">Atendente / Caixa</option>
                  <option value="tecnico">Técnico</option>
                  <option value="admin">Admin / Dono</option>
                </select>
                <input placeholder="Senha inicial (mín. 4 dígitos)" value={newUserPin} onChange={(e) => setNewUserPin(e.target.value)} style={{ width: 190 }} />
                <button className="btn" type="submit">Adicionar</button>
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
