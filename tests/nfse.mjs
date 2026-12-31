// NFS-e nacional (31/12/2026): configuração, separação peça x serviço,
// DPS assinada, cancelamento e endpoint com deps falsas. Sintético:
// nenhum certificado real, nenhuma rede, nenhuma nota de verdade.
import { buildSync } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import forge from 'node-forge';

const bundleDir = join(process.cwd(), 'node_modules', '.cache', 'kactus-tests');
mkdirSync(bundleDir, { recursive: true });
function bundle(entry, name) {
  const out = join(bundleDir, name);
  buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, external: ['node-forge'] });
  return import(out + '?v=' + Date.now());
}
const front = await bundle('src/nfse.ts', 'nfse-front.mjs');
const server = await bundle('api/_lib/nfse.ts', 'nfse-server.mjs');
const handlerMod = await bundle('api/nfse.ts', 'nfse-handler.mjs');
const supabaseMod = await bundle('api/_lib/supabase.ts', 'nfse-sb.mjs');

let n = 0;
const t = async (name, fn) => { await fn(); n += 1; console.log(`ok ${n} — ${name}`); };

const settings = {
  shopName: 'Loja Teste', address: 'Rua 1', phone: '', cnpj: '11.222.333/0001-81',
  warrantyMonths: 3, commissionPercent: 0, templates: {},
  fiscal: {
    ...front.defaultFiscalConfig(),
    enabled: true, regime: 'simples', totalTaxPercent: 6, accountantConfirmed: true,
  },
};

await t('configuração completa passa; sem contador/regime/certificado trava', () => {
  assert.deepEqual(front.fiscalConfigMissing(settings), []);
  const semContador = { ...settings, fiscal: { ...settings.fiscal, accountantConfirmed: false } };
  assert.match(front.fiscalConfigMissing(semContador).join(' '), /contador/);
  const producao = { ...settings, fiscal: { ...settings.fiscal, environment: 'producao' } };
  assert.match(front.fiscalConfigMissing(producao).join(' '), /produção/);
  assert.equal(server.certificateInstalled({}), false);
  assert.equal(server.certificateFromEnv({}), null);
});

await t('padrões da nota real da loja, sem liberar produção', () => {
  const d = front.defaultFiscalConfig();
  assert.equal(d.enabled, false);
  assert.equal(d.environment, 'homologacao');
  assert.equal(d.accountantConfirmed, false);
  assert.equal(d.regime, 'simples');
  assert.equal(d.simplesCashBasis, true);
  assert.equal(d.nationalCode, '140201');
  assert.equal(d.municipalCode, '');
  assert.equal(d.issRate, 2.09);
  assert.equal(d.nbs, '120017000');
  assert.ok(d.series >= 1 && d.series <= 49999);
  // Configuração antiga não confirmada migra a sugestão errada.
  const antiga = front.normalizeFiscalConfig({ nationalCode: '140101', issRate: 3, regime: '', nbs: '' });
  assert.equal(antiga.nationalCode, '140201');
  assert.equal(antiga.issRate, 2.09);
  assert.equal(antiga.regime, 'simples');
  // Código municipal de 6 dígitos trava: na DPS são 3 ou branco.
  const mun = { ...settings, fiscal: { ...settings.fiscal, municipalCode: '140201' } };
  assert.match(front.fiscalConfigMissing(mun).join(' '), /3 dígitos/);
  assert.match(server.fiscalMissing(server.parseFiscalConfig(mun.fiscal), '11222333000181').join(' '), /3 dígitos/);
});

await t('peça do estoque fica fora; avulso e mão de obra são serviço', () => {
  const order = {
    id: 'o1', number: 1001, customerId: 'c1', deviceBrand: 'Samsung', deviceModel: 'A54',
    serviceDone: 'Troca de tela', defect: 'Tela quebrada', laborCost: 50, discount: 10,
    parts: [
      { productId: 'p1', name: 'Tela A54', price: 300, qty: 1 },
      { productId: 'avulso-1', name: 'Formatação', price: 80, qty: 1 },
    ],
  };
  const draft = front.nfseDraftFromOrder(order, { id: 'c1', name: 'Maria', phone: '', cpf: '' }, [{ id: 'p1' }]);
  assert.equal(draft.serviceAmount, 130);
  assert.equal(draft.partsAmount, 300);
  assert.equal(draft.hasStockParts, true);
  assert.match(front.nfseDraftError(draft), /nome.*CPF\/CNPJ|CPF\/CNPJ.*nome/);
  assert.equal(front.nfseDraftError({ ...draft, takerName: '' }), null);
  assert.match(front.nfseDraftError({ ...draft, serviceAmount: 0 }), /valor do serviço/);
  assert.match(front.nfseDraftError({ ...draft, takerDoc: '11111111111' }), /inválido/);
});

function testCertificate() {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = '01';
  cert.validity.notBefore = new Date();
  cert.validity.notAfter = new Date(Date.now() + 86400000);
  const attrs = [{ name: 'commonName', value: 'Loja Teste' }];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  return {
    privateKeyPem: forge.pki.privateKeyToPem(keys.privateKey),
    certificatePem: forge.pki.certificateToPem(cert),
  };
}

await t('DPS 1.02 monta na ordem, assina e compacta; cancelamento e101101', () => {
  const cfg = server.parseFiscalConfig(settings.fiscal);
  const inf = server.buildInfDps({
    environment: 'homologacao', cnpj: '11222333000181', series: 900, number: 7,
    issuedAt: '2026-12-31T12:00:00-03:00', competence: '2026-12-31', config: cfg,
    takerName: 'Maria & Filhos', takerDoc: '52998224725',
    description: 'Conserto <tela>', serviceAmount: 130, discount: 10,
  });
  assert.equal(inf.id.length, 45);
  assert.match(inf.xml, /<tpAmb>2<\/tpAmb>/);
  assert.match(inf.xml, /<finNFSe>0<\/finNFSe>/);
  assert.match(inf.xml, /<opSimpNac>3<\/opSimpNac><regApTribSN>1<\/regApTribSN>/);
  assert.match(inf.xml, /<cTribNac>140201<\/cTribNac>/);
  assert.match(inf.xml, /<cNBS>120017000<\/cNBS>/);
  assert.doesNotMatch(inf.xml, /<cTribMun>/);
  assert.match(inf.xml, /Maria &amp; Filhos/);
  assert.match(inf.xml, /<pTotTribSN>6\.00<\/pTotTribSN>/);
  assert.doesNotMatch(inf.xml, /<pAliq>/);
  const signed = server.signEnveloped('DPS', inf, testCertificate());
  assert.match(signed, /^<\?xml version="1\.0" encoding="UTF-8"\?><DPS /);
  assert.match(signed, /<Signature xmlns="http:\/\/www\.w3\.org\/2000\/09\/xmldsig#"><SignedInfo>/);
  assert.match(signed, /rsa-sha1/);
  assert.equal(server.gunzipB64(server.gzipB64(signed)), signed);

  const semTomador = server.buildInfDps({ environment: 'homologacao', cnpj: '11222333000181', series: 900, number: 8, issuedAt: '2026-12-31T12:00:00-03:00', competence: '2026-12-31', config: cfg, takerName: 'Maria', takerDoc: '', description: 'Conserto', serviceAmount: 100, discount: 0 });
  assert.doesNotMatch(semTomador.xml, /<toma>/);
  const cancel = server.buildCancelInf({
    environment: 'homologacao', cnpj: '11222333000181',
    accessKey: '5'.repeat(50), reasonCode: 2,
    reason: 'Serviço não prestado ao cliente', eventAt: '2026-12-31T13:00:00-03:00',
  });
  assert.match(cancel.xml, /<e101101>/);
  assert.match(cancel.xml, /<cMotivo>2<\/cMotivo>/);
});

await t('endpoint: técnico barrado, rascunho idempotente, sem certificado não emite', async () => {
  const users = {
    'u-admin': { id: 'u-admin', authUuid: '00000000-0000-4000-8000-000000000001', name: 'Dono', role: 'admin', active: true },
    'u-tecnico': { id: 'u-tecnico', authUuid: '00000000-0000-4000-8000-000000000003', name: 'Técnico', role: 'tecnico', active: true },
  };
  const invoices = [];
  const deps = {
    jwtSecret: 'segredo-teste',
    async rpc(name, args) {
      if (name === 'auth_lookup_user_by_id') {
        const user = users[args.p_user_id];
        return user ? { user, credential: { tokenVersion: 1 } } : null;
      }
      throw new Error(name);
    },
    async rest(path, init = {}) {
      if (path.startsWith('settings?')) return [{ cnpj: settings.cnpj, fiscal_config: settings.fiscal }];
      if (path.startsWith('orders?')) return [{ id: 'o1', number: 1001 }];
      if (path.startsWith('nfse_invoices?order_id=')) return invoices;
      if (path === 'nfse_invoices' && init.method === 'POST') {
        const row = {
          ...init.body, status: 'rascunho', dps_number: null, dps_id: '', access_key: '',
          nfse_number: '', dps_xml: '', nfse_xml: '', rejection: '', cancel_reason: '',
          created_at: '2026-12-31T12:00:00Z', updated_at: '2026-12-31T12:00:00Z', authorized_at: null,
        };
        invoices.push(row);
        return [row];
      }
      if (path.startsWith('nfse_invoices?id=') && init.method === 'PATCH') {
        const row = invoices[0];
        Object.assign(row, init.body);
        return [row];
      }
      throw new Error(path);
    },
  };
  const handler = handlerMod.createNfseHandler(deps, {});
  const call = async (user, body) => {
    const { token } = supabaseMod.signStaffJwt(deps, user, 1);
    let status = 0; let payload = null;
    await handler(
      { method: 'POST', headers: { authorization: `Bearer ${token}` }, body },
      { status(c) { status = c; return this; }, json(b) { payload = b; } },
    );
    return { status, payload };
  };
  const draft = {
    takerName: '', takerDoc: '', description: 'Conserto de celular',
    serviceAmount: 130, partsAmount: 300, discount: 0,
  };
  assert.equal((await call(users['u-tecnico'], { action: 'state', orderId: 'o1' })).status, 403);
  const first = await call(users['u-admin'], { action: 'draft', orderId: 'o1', draft });
  const second = await call(users['u-admin'], { action: 'draft', orderId: 'o1', draft });
  assert.equal(first.status, 200);
  assert.equal(second.payload.invoice.id, first.payload.invoice.id);
  assert.equal(invoices.length, 1);
  const emit = await call(users['u-admin'], { action: 'emit', orderId: 'o1', draft });
  assert.equal(emit.status, 400);
  assert.match(emit.payload.error, /Certificado A1 não instalado/);
  assert.equal(invoices[0].status, 'rascunho');
});

console.log(`nfse: ${n} testes ok`);
