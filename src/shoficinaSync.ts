// Sincronização automática SHOficina → PDV (30/12/2026): o mesmo
// programinha local do PC da loja (o do WhatsApp automático, mesma
// chave X-Chave) vigia a pasta de backups do SHOficina, lê o Dados.MDB
// somente leitura e expõe o pacote. O PDV pergunta de minuto em minuto
// se há backup novo pendente; havendo, baixa o pacote, mescla com
// mergeShofSync (src/shoficina.ts) e confirma com o ack — o baseline
// (estado) e os conflitos ficam guardados no programinha, nunca na
// nuvem. Sem programinha no ar, tudo fica em silêncio e a importação
// manual continua valendo como reserva.
import { chamar, type WhatsappLocalConfig } from './whatsappLocal';
import type { ShofConflito, ShofPacote, ShofSyncEstado } from './shoficina';

/** Resumo de uma sincronização aplicada, como vai no ack e volta no status. */
export interface ShofSyncResumo {
  clientesNovos: number;
  clientesAtualizados: number;
  produtosNovos: number;
  produtosAtualizados: number;
  osNovas: number;
  osAtualizadas: number;
  aparelhosNovos?: number;
  aparelhosAtualizados?: number;
  aparelhosConferir?: number;
  conflitos: number;
  /** Avisos de WhatsApp ao cliente gerados nesta sincronização
   * (OS recente que caiu com status ou mudou de status). */
  avisosOs?: number;
}

export interface ShofSyncStatus {
  ativo: boolean;
  pasta: string;
  arquivo: string | null;
  hashArquivo: string | null;
  hashAplicado: string | null;
  pendente: boolean;
  ultimoBackupEm: string | null;
  ultimaSincronizacaoEm: string | null;
  ultimoResumo: ShofSyncResumo | null;
  conflitos: ShofConflito[];
  aparelhos?: number | null;
  erro: string | null;
}

export interface ShofSyncPacoteResposta {
  hashArquivo: string;
  arquivo: string;
  pacote: ShofPacote;
  estado: ShofSyncEstado;
  /** Chaves que o Dono resolveu como "usar o do SHOficina": a próxima
   * sincronização aplica esses registros mesmo divergentes. */
  forcar?: string[];
}

function erroResposta(res: Response): Error {
  if (res.status === 401) return new Error('Chave incorreta. Confira a chave no arquivo config.json do programa no PC.');
  return new Error('O programa do PC respondeu com erro.');
}

export async function shofSyncStatus(cfg: WhatsappLocalConfig): Promise<ShofSyncStatus> {
  const res = await chamar(cfg, '/shoficina/status');
  if (!res.ok) throw erroResposta(res);
  return (await res.json()) as ShofSyncStatus;
}

/** Pacote do backup mais novo + baseline. Null quando o programinha
 * ainda não leu nenhum backup (404). Pacote grande (~3 MB): 30s. */
export async function shofSyncPacote(cfg: WhatsappLocalConfig): Promise<ShofSyncPacoteResposta | null> {
  const res = await chamar(cfg, '/shoficina/pacote', undefined, 30000);
  if (res.status === 404) return null;
  if (!res.ok) throw erroResposta(res);
  return (await res.json()) as ShofSyncPacoteResposta;
}

/** Confirma que o pacote foi aplicado: guarda o novo baseline, os
 * conflitos visíveis e o resumo no programinha. */
export async function shofSyncAck(
  cfg: WhatsappLocalConfig,
  ack: {
    hashArquivo: string;
    estado: ShofSyncEstado;
    conflitos: ShofConflito[];
    resumo: ShofSyncResumo;
  },
): Promise<void> {
  const res = await chamar(cfg, '/shoficina/ack', {
    method: 'POST',
    body: JSON.stringify(ack),
  }, 30000);
  if (!res.ok) throw erroResposta(res);
}

/** Resolução de conflito pelo Dono: 'pdv' aceita a divergência (o
 * programinha grava o baseline com os hashes do conflito); 'shoficina'
 * faz a próxima sincronização aplicar o registro do SHOficina. */
export async function shofSyncResolverConflito(
  cfg: WhatsappLocalConfig,
  chave: string,
  decisao: 'pdv' | 'shoficina',
): Promise<void> {
  const res = await chamar(cfg, '/shoficina/conflito/resolver', {
    method: 'POST',
    body: JSON.stringify({ chave, decisao }),
  });
  if (!res.ok) throw erroResposta(res);
}
