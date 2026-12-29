import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { LOGO_DATA_URI } from '../logo';
import type { Customer, Sale, ServiceOrder, Settings } from '../types';
import { brl, fmtDate, fmtDateTimeFull, fmtExpectedDateFull, orderTotal, warrantyEndDate, warrantyTermLines } from '../store';
import {
  canAutoPrint, currentPrintHtml, designatedPrinter, loadPrintAuto,
  loadWhatsappConfig, printViaGateway, printerKindLabel, type PrinterKind,
} from '../printers';

import { OS_COPIES, PRINT_FORMAT_LABELS, PRINT_PAGE_CSS, resolvePrintFormat, type PrintFormat } from '../printFormat';

export type { PrintFormat };

/**
 * O documento impresso vive num portal direto no <body> (#print-root),
 * fora da árvore do app. Antes ele ficava dentro da tela e a impressão
 * escondia o resto com `visibility: hidden` — o conteúdo da tela, mesmo
 * invisível, continuava ocupando altura e gerava uma segunda folha em
 * branco. Com o portal, o CSS de impressão apaga os irmãos com
 * `display: none` e só o documento pagina.
 */
function getPrintRoot(): HTMLElement {
  let el = document.getElementById('print-root');
  if (!el) {
    el = document.createElement('div');
    el.id = 'print-root';
    document.body.appendChild(el);
  }
  return el;
}

export function PrintDoc({
  format,
  settings,
  order,
  customer,
  sale,
  orderNumbers,
  technicianName,
  printedBy,
}: {
  format: PrintFormat;
  settings: Settings;
  order?: ServiceOrder;
  customer?: Customer | null;
  sale?: Sale;
  /** Números das OS vinculadas à venda (o id não é legível no cupom). */
  orderNumbers?: number[];
  /** Nome do técnico da OS (sai na tabela da folha A4). */
  technicianName?: string;
  /** Quem está imprimindo (rodapé da folha A4, como no modelo da loja). */
  printedBy?: string;
}) {
  // OS sempre em A4 (assinaturas); venda sempre na térmica.
  format = resolvePrintFormat({ order, sale }, format);
  const cls = `print-area ${format === 'a4' ? 'a4' : format}`;
  return createPortal(
    <>
      {/* @page por formato (ver printFormat.ts): A4 retrato com margem;
          térmica com margem zero para o navegador não encolher o cupom. */}
      <style>{PRINT_PAGE_CSS[format]}</style>
      <div className={cls} id="print-area">
        {format === 'a4' && order ? (
          /* 2 vias por padrão (29/12/2026): cliente e loja, uma folha
             para cada — a quebra de página entre elas vai no CSS
             (.os-via em index.css). */
          OS_COPIES.map((via) => (
            <div className="os-via" key={via}>
              <OsA4 settings={settings} order={order} customer={customer} technicianName={technicianName} printedBy={printedBy} via={via} />
            </div>
          ))
        ) : (
          <>
            <div className="p-center">
              <img className="p-logo" src={LOGO_DATA_URI} alt={settings.shopName} style={format === 'a4' ? { maxHeight: 110 } : undefined} />
              <div className="p-shop"><strong>{settings.shopName}</strong></div>
              <div>{settings.address}</div>
              <div>WhatsApp: {settings.phone}</div>
            </div>
            <hr />
            {order && (
              <>
                <div className="p-center p-title"><strong>ORDEM DE SERVIÇO #{order.number}</strong></div>
                <div>Data: {fmtDateTimeFull(order.createdAt)}</div>
                <div>Cliente: {customer?.name || '—'}</div>
                <div>Telefone: {customer?.phone || '—'}</div>
                <div>Aparelho: {order.deviceBrand} {order.deviceModel}</div>
                <div>Defeito: {order.defect}</div>
                {order.diagnosis && <div>Diagnóstico: {order.diagnosis}</div>}
                {order.serviceDone && <div>Serviço: {order.serviceDone}</div>}
                <div>Status: {order.status}</div>
                <div>Previsão: {fmtExpectedDateFull(order.expectedDate)}</div>
                <hr />
                <table>
                  <tbody>
                    {order.laborCost > 0 && (
                      <tr><td>Serviço</td><td style={{ textAlign: 'right' }}>{brl(order.laborCost)}</td></tr>
                    )}
                    {order.parts.map((p, i) => (
                      <tr key={i}><td>{p.qty}x {p.name}</td><td style={{ textAlign: 'right' }}>{brl(p.price * p.qty)}</td></tr>
                    ))}
                    {order.discount > 0 && <tr><td>Desconto</td><td style={{ textAlign: 'right' }}>- {brl(order.discount)}</td></tr>}
                    <tr className="p-total"><td><strong>Total</strong></td><td style={{ textAlign: 'right' }}><strong>{brl(orderTotal(order))}</strong></td></tr>
                    <tr><td>Pagamento</td><td style={{ textAlign: 'right' }}>{order.paid ? `Pago (${order.paymentMethod || '—'})` : 'A receber'}</td></tr>
                  </tbody>
                </table>
                <hr />
                {warrantyTermLines(order, settings.warrantyMonths).map((line, i) => <div key={i}>{line}</div>)}
              </>
            )}
            {sale && (
              <>
                <div className="p-center p-title"><strong>CUPOM DE VENDA #{sale.number}</strong></div>
                <div>Data: {fmtDateTimeFull(sale.createdAt)}</div>
                <div>Atendente: {sale.cashier}</div>
                {orderNumbers && orderNumbers.length > 0 && <div>OS vinculada: {orderNumbers.map((n) => `#${n}`).join(', ')}</div>}
                <hr />
                <table>
                  <tbody>
                    {sale.items.map((it, i) => (
                      <tr key={i}><td>{it.qty}x {it.name}</td><td style={{ textAlign: 'right' }}>{brl(it.price * it.qty)}</td></tr>
                    ))}
                    {sale.discount > 0 && <tr><td>Desconto</td><td style={{ textAlign: 'right' }}>- {brl(sale.discount)}</td></tr>}
                    <tr className="p-total"><td><strong>Total</strong></td><td style={{ textAlign: 'right' }}><strong>{brl(sale.total)}</strong></td></tr>
                    <tr><td>Pagamento</td><td style={{ textAlign: 'right' }}>{sale.paymentMethod}</td></tr>
                    {sale.change > 0 && <tr><td>Troco</td><td style={{ textAlign: 'right' }}>{brl(sale.change)}</td></tr>}
                  </tbody>
                </table>
                <hr />
                {/* Cupom de venda é só o básico de nota (pedido do Dhiego em
                    29/12/2026). O termo por peça/serviço continua na OS A4. */}
                <div className="p-center">Obrigado pela preferência!</div>
                {format === 'a4' && (
                  <div className="sig">
                    <div>Cliente</div>
                    <div>{settings.shopName}</div>
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>
    </>,
    getPrintRoot(),
  );
}

/** Fim da garantia (entrega + meses) já formatado, ou null sem entrega. */
function warrantyUntil(order: ServiceOrder, months: number): string | null {
  const end = warrantyEndDate(order.deliveredAt, months);
  return end ? fmtDate(end) : null;
}

/**
 * OS em folha A4 no modelo que a loja já usava: formulário com caixas —
 * cabeçalho com logo e número da OS, dados do cliente e do aparelho,
 * defeito, laudo, peças/serviços com técnico e totais, forma de
 * pagamento, termo de garantia e assinaturas. CPF/CNPJ sai preenchido
 * quando cadastrado; sem cadastro (e acessórios) sai em branco para preencher à mão,
 * como no formulário antigo.
 */
function OsA4({
  settings,
  order,
  customer,
  technicianName,
  printedBy,
  via,
}: {
  settings: Settings;
  order: ServiceOrder;
  customer?: Customer | null;
  technicianName?: string;
  printedBy?: string;
  /** Rótulo da via impressa ("Via do cliente" / "Via da loja"). */
  via: string;
}) {
  const partsTotal = order.parts.reduce((s, p) => s + p.price * p.qty, 0);
  const subtotal = partsTotal + order.laborCost;
  const total = orderTotal(order);
  const until = warrantyUntil(order, settings.warrantyMonths);
  const termLines = warrantyTermLines(order, settings.warrantyMonths, until);
  // OS carregada (muitos itens e/ou cláusulas do termo) compacta para
  // continuar cabendo em 1 folha A4; OS comum mantém o tamanho normal.
  const compact = order.parts.length >= 5 || termLines.length >= 6;
  const tech = technicianName || '—';
  let item = 0;
  return (
    <>
      <div className={`os-form${compact ? ' os-compact' : ''}`}>
        <div className="os-head">
          <img src={LOGO_DATA_URI} alt={settings.shopName} />
          <div className="os-head-info">
            <div className="os-shop">{settings.shopName}</div>
            <div>{settings.address}</div>
            <div>WhatsApp: {settings.phone}</div>
            {settings.cnpj && <div>CNPJ {settings.cnpj}</div>}
          </div>
          <div className="os-number">
            <div className="os-number-label">Ordem de serviço</div>
            <div className="os-number-value">#{order.number}</div>
            <div className="os-via-label">{via}</div>
          </div>
        </div>

        <div className="os-box">
          <div className="os-label">Cliente</div>
          <div className="os-client-name">{customer?.name || '—'}</div>
          <div className="os-grid">
            <div className="os-field">
              <div className="os-label">Telefone</div>
              <div className="os-value">{customer?.phone || '—'}</div>
            </div>
            <div className="os-field">
              <div className="os-label">CPF/CNPJ</div>
              <div className={`os-value${customer?.cpf ? '' : ' os-blank'}`}>{customer?.cpf || ''}</div>
            </div>
            <div className="os-field">
              <div className="os-label">Data de entrada</div>
              <div className="os-value">{fmtDateTimeFull(order.createdAt)}</div>
            </div>
            <div className="os-field">
              <div className="os-label">Previsão de entrega</div>
              <div className="os-value">{fmtExpectedDateFull(order.expectedDate)}</div>
            </div>
          </div>
        </div>

        <div className="os-box">
          <div className="os-grid">
            <div className="os-field">
              <div className="os-label">Marca</div>
              <div className="os-value">{order.deviceBrand || '—'}</div>
            </div>
            <div className="os-field">
              <div className="os-label">Modelo</div>
              <div className="os-value">{order.deviceModel || '—'}</div>
            </div>
            <div className="os-field">
              <div className="os-label">IMEI</div>
              <div className="os-value">{order.imei || ''}</div>
            </div>
            <div className="os-field">
              <div className="os-label">Status</div>
              <div className="os-value">{order.status}</div>
            </div>
            <div className="os-field">
              <div className="os-label">Prioridade</div>
              <div className="os-value">{order.priority}</div>
            </div>
          </div>
        </div>

        <div className="os-box">
          <div className="os-label">Defeito reclamado</div>
          <div className="os-text">{order.defect}</div>
        </div>

        <div className="os-box">
          <div className="os-label">Laudo técnico / serviço executado</div>
          <div className="os-text">
            {[order.diagnosis, order.serviceDone].filter(Boolean).join('\n')}
          </div>
        </div>

        <div className="os-box">
          <div className="os-label">Acessórios</div>
          <div className="os-text" />
        </div>

        <div className="os-box">
          <div className="os-label">Peças substituídas / serviços</div>
          <table className="os-items">
            <thead>
              <tr>
                <th className="ctr">It.</th>
                <th>Descrição</th>
                <th>Técnico/Responsável</th>
                <th className="ctr">Qtd</th>
                <th className="num">Vlr. Un.</th>
                <th className="num">Vlr. Total</th>
              </tr>
            </thead>
            <tbody>
              {order.parts.map((p, i) => (
                <tr key={i}>
                  <td className="ctr">{++item}</td>
                  <td>{p.name}</td>
                  <td>{tech}</td>
                  <td className="ctr">{p.qty}</td>
                  <td className="num">{brl(p.price)}</td>
                  <td className="num">{brl(p.price * p.qty)}</td>
                </tr>
              ))}
              {order.laborCost > 0 && (
                <tr>
                  <td className="ctr">{++item}</td>
                  <td>Serviço</td>
                  <td>{tech}</td>
                  <td className="ctr">1</td>
                  <td className="num">{brl(order.laborCost)}</td>
                  <td className="num">{brl(order.laborCost)}</td>
                </tr>
              )}
              {item === 0 && (
                <tr>
                  <td className="ctr">1</td>
                  <td />
                  <td>{tech}</td>
                  <td className="ctr" />
                  <td className="num" />
                  <td className="num" />
                </tr>
              )}
            </tbody>
          </table>
          <div className="os-totals">
            <div className="p-row"><span>Subtotal</span><span>{brl(subtotal)}</span></div>
            {order.discount > 0 && (
              <div className="p-row"><span>Desconto</span><span>- {brl(order.discount)}</span></div>
            )}
            <div className="p-row os-grand"><span>Total</span><span>{brl(total)}</span></div>
          </div>
        </div>

        <div className="os-box">
          <div className="os-label">Forma(s) de pagamento</div>
          <div className="os-grid">
            <div className="os-field">
              <div className="os-label">Forma</div>
              <div className="os-value">{order.paymentMethod || '—'}</div>
            </div>
            <div className="os-field">
              <div className="os-label">Valor</div>
              <div className="os-value">{brl(total)}</div>
            </div>
            <div className="os-field">
              <div className="os-label">Pago?</div>
              <div className="os-value">{order.paid ? 'SIM' : 'NÃO'}</div>
            </div>
          </div>
        </div>

        <div className="os-box">
          <div className="os-label">Termo de garantia</div>
          {termLines.map((line, i) => (
            <div key={i} style={i > 0 ? { marginTop: 4 } : undefined}>{line}</div>
          ))}
          <div style={{ marginTop: 8 }}>
            Declaro estar recebendo o material constante nesta Ordem de Serviço devidamente reparado.
          </div>
          <div className="os-sig">
            <div>
              Assinatura do cliente
              <br />
              {(customer?.name || '').toUpperCase()}
            </div>
            <div>{settings.shopName}</div>
          </div>
        </div>
      </div>
      <div className={`os-foot${compact ? ' os-compact' : ''}`}>
        <span>{printedBy ? `Usuário: ${printedBy}` : ''}</span>
        <span>Impresso em {fmtDateTimeFull(new Date().toISOString())}</span>
      </div>
    </>
  );
}

/**
 * Modal de imprimir. Com impressora designada pelo Dono e o automático
 * ligado neste PC, imprime sozinho na certa ao abrir (faixa verde, sem
 * escolher impressora) — desenho aprovado em 29/12/2026. Sem designação,
 * automático desligado ou programa do PC sem resposta: jeito manual de
 * sempre, pela janela do navegador.
 */
export function PrintPreview({
  title,
  format,
  onFormat,
  allowedFormats,
  hint,
  onClose,
  settings,
  kind,
  children,
}: {
  title: string;
  format: PrintFormat;
  onFormat: (f: PrintFormat) => void;
  /** Formatos oferecidos: OS só A4; venda só térmica. */
  allowedFormats: PrintFormat[];
  hint: string;
  onClose: () => void;
  /** Configurações da loja (impressoras designadas). */
  settings?: Settings;
  /** OS vai para a A4 designada; cupom, para a térmica designada. */
  kind?: PrinterKind;
  children: React.ReactNode;
}) {
  const cfg = loadWhatsappConfig();
  const printerName = settings && kind ? designatedPrinter(settings, kind) : '';
  const auto = !!(settings && kind && canAutoPrint(settings, kind, cfg, loadPrintAuto()));
  const [estado, setEstado] = useState<'manual' | 'enviando' | 'impresso' | 'falhou'>(auto ? 'enviando' : 'manual');
  const [erro, setErro] = useState('');
  const jaImprimiu = useRef(false);

  async function imprimirAutomatico() {
    if (!kind || !printerName) return;
    setEstado('enviando');
    setErro('');
    try {
      const html = currentPrintHtml(format, title);
      if (!html) throw new Error('documento não estava pronto');
      await printViaGateway(cfg, { tipo: kind, impressora: printerName, titulo: title, html });
      setEstado('impresso');
    } catch (e) {
      setEstado('falhou');
      setErro(e instanceof Error ? e.message : 'sem resposta do programa do PC');
    }
  }

  // Ao abrir com automático ligado, já manda para a designada — uma vez
  // só (reabrir o modal é outra impressão; "Imprimir de novo" repete).
  useEffect(() => {
    if (auto && !jaImprimiu.current) {
      jaImprimiu.current = true;
      void imprimirAutomatico();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>{title}</h2>
        {auto && estado !== 'falhou' && (
          <div className="print-auto-banner" role="status">
            {estado === 'impresso'
              ? `Impresso na ${printerName} — ${kind ? printerKindLabel(kind) : ''}, sem escolher impressora.`
              : `Imprimindo na ${printerName} — ${kind ? printerKindLabel(kind) : ''}, sem escolher impressora.`}
          </div>
        )}
        {auto && estado === 'falhou' && (
          <div className="notice" role="status">
            Não consegui imprimir automático na {printerName} ({erro}). Confira se o programa do PC da loja
            está aberto, ou imprima pelo navegador aqui embaixo escolhendo essa impressora.
          </div>
        )}
        {!auto && printerName && (
          <p className="muted small" style={{ margin: '0 0 10px' }}>
            Impressora designada para {kind === 'os' ? 'a OS' : 'o cupom'}: <strong>{printerName}</strong>.
            O automático está desligado neste aparelho, então escolha ela na janela de impressão.
          </p>
        )}
        <div className="toolbar">
          <label className="small" htmlFor="print-format"><strong>Formato:</strong></label>
          {allowedFormats.length > 1 ? (
            <select
              id="print-format"
              value={format}
              onChange={(e) => onFormat(e.target.value as PrintFormat)}
            >
              {allowedFormats.map((f) => (
                <option key={f} value={f}>{PRINT_FORMAT_LABELS[f]}</option>
              ))}
            </select>
          ) : (
            <span className="small">{PRINT_FORMAT_LABELS[allowedFormats[0]]}</span>
          )}
          <span className="spacer" />
          <span className="kbd-hint">{hint}</span>
        </div>
        {format !== 'a4' && !auto && (
          <p className="muted small" style={{ margin: '0 0 10px' }}>
            Na janela de impressão: papel {format === 'thermal-58' ? '58mm' : '80mm'},
            margens &quot;Nenhuma&quot; e escala 100%.
          </p>
        )}
        <div style={{ border: '1px dashed var(--line)', borderRadius: 8, padding: 16, background: 'var(--bg)', maxHeight: 380, overflow: 'auto' }}>
          {children}
        </div>
        <div className="actions">
          <button className="btn ghost" onClick={onClose}>Fechar</button>
          {auto ? (
            <>
              <button className="btn secondary" onClick={() => window.print()}>
                Imprimir pelo navegador (manual)
              </button>
              <button className="btn" onClick={() => void imprimirAutomatico()} disabled={estado === 'enviando'} autoFocus>
                {estado === 'enviando' ? 'Imprimindo…' : 'Imprimir de novo'}
              </button>
            </>
          ) : (
            <button className="btn" onClick={() => window.print()} autoFocus>Imprimir</button>
          )}
        </div>
      </div>
    </div>
  );
}
