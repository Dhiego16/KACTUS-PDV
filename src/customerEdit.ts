// Edição de dados do cliente (31/12/2026, pedido do Dhiego).
// Antes só o CPF/CNPJ era editável no detalhe; nome e telefone só
// entravam no cadastro novo e endereço nem era campo.
//
// Regras:
// - Nome é obrigatório. Telefone: se mudar, precisa ser válido
//   (mesma régua dos avisos de WhatsApp); telefone antigo estranho
//   do SHOficina não trava editar só o nome, por exemplo.
// - CPF/CNPJ opcional; preenchido, dígitos verificadores conferidos.
// - Endereço opcional, texto livre curto.
// - Editar nunca apaga nem mescla cliente: mesmo id, e os retratos
//   de nome/telefone/CPF em contas a receber e vendas de aparelho
//   do mesmo cliente acompanham, para a tela não mostrar dado velho.
//   OS e venda comum leem o cliente pelo id, então refletem sozinhas.
import type { Customer, DB } from './types';
import { formatCpfCnpj, isValidCpfCnpj } from './store';
import { validWhatsappPhone } from './unitvNotices';

export interface CustomerEditInput {
  name: string;
  phone: string;
  cpf: string;
  address: string;
}

const digits = (s: string) => (s || '').replace(/\D/g, '');

/** Erro de validação ou null. `current` é o cliente antes da edição. */
export function validateCustomerEdit(
  input: CustomerEditInput,
  current: Pick<Customer, 'phone'>,
): string | null {
  if (!input.name.trim()) return 'O nome do cliente não pode ficar em branco.';
  const phone = input.phone.trim();
  if (!phone) return 'O telefone/WhatsApp não pode ficar em branco.';
  // Só cobra formato válido de quem está trocando o número: cadastro
  // antigo do SHOficina pode ter telefone estranho e isso não pode
  // travar corrigir o nome/CPF.
  if (digits(phone) !== digits(current.phone) && !validWhatsappPhone(phone)) {
    return 'Telefone inválido. Confira o DDD e o número, ex.: (62) 99999-9999.';
  }
  if (!isValidCpfCnpj(input.cpf)) {
    return 'CPF/CNPJ inválido. Confira os números ou deixe em branco.';
  }
  if (input.address.trim().length > 200) {
    return 'Endereço muito longo. Resuma em até 200 caracteres.';
  }
  return null;
}

/**
 * Aplica a edição no banco local (mesma função usada pelo update da
 * tela, que sincroniza em tempo real). Retorna false se o cliente
 * não existe mais. Não cria, não apaga e não mescla ninguém.
 */
export function applyCustomerEdit(
  db: Pick<DB, 'customers' | 'receivables' | 'deviceSales'>,
  customerId: string,
  input: CustomerEditInput,
): boolean {
  const customer = db.customers.find((c) => c.id === customerId);
  if (!customer) return false;
  customer.name = input.name.trim();
  customer.phone = input.phone.trim();
  customer.cpf = formatCpfCnpj(input.cpf);
  customer.address = input.address.trim();
  // Retratos guardados na criação acompanham o cadastro corrigido.
  for (const r of db.receivables || []) {
    if (r.customerId !== customerId) continue;
    r.customerName = customer.name;
    r.customerPhone = customer.phone;
  }
  for (const s of db.deviceSales || []) {
    if (s.customerId !== customerId) continue;
    s.customerName = customer.name;
    s.customerPhone = customer.phone;
    s.customerCpf = customer.cpf || undefined;
  }
  return true;
}
