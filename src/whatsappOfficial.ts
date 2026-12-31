// WhatsApp oficial direto na Meta (Cloud API), sem integrador.
// Nasce DESLIGADO: nada envia pelo oficial até o Dono configurar
// conta/número/modelos/token e ativar na tela. Token, segredo do
// app e código de verificação do webhook nunca moram aqui: vão só
// para o servidor, criptografados (api/whatsapp-official.ts).
//
// Painel escondido a pedido do Dono (31/12/2026): enquanto esta flag
// for false, o painel "WhatsApp oficial direto na Meta" não aparece
// em Dados da loja e nenhum envio oficial é tentado, mesmo se a
// configuração salva estiver ativada. Código, configuração e
// servidor ficam intactos: para religar, trocar para true e publicar.
export const WHATSAPP_OFFICIAL_ENABLED = false;
export interface WhatsappOfficialConfig {
  enabled: boolean;
  mode: 'desligado' | 'teste' | 'oficial';
  wabaId: string;
  phoneNumberId: string;
  displayPhone: string;
  templateOs: string;
  templateUnitv: string;
  templateLanguage: string;
  utilityPrice: number;
  fallbackLocal: boolean;
  activatedAt: string;
}
export function defaultWhatsappOfficialConfig(): WhatsappOfficialConfig {
  return { enabled:false, mode:'desligado', wabaId:'', phoneNumberId:'', displayPhone:'',
    templateOs:'kactus_aviso_os', templateUnitv:'kactus_aviso_unitv', templateLanguage:'pt_BR',
    utilityPrice:0.035, fallbackLocal:true, activatedAt:'' };
}
export function normalizeWhatsappOfficialConfig(raw: unknown): WhatsappOfficialConfig {
  const base=defaultWhatsappOfficialConfig();
  if(!raw||typeof raw!=='object') return base;
  const r=raw as Partial<WhatsappOfficialConfig>;
  const mode=r.mode==='teste'||r.mode==='oficial'?r.mode:'desligado';
  return { enabled:WHATSAPP_OFFICIAL_ENABLED&&r.enabled===true&&mode!=='desligado', mode,
    wabaId:String(r.wabaId||'').replace(/\D/g,'').slice(0,32),
    phoneNumberId:String(r.phoneNumberId||'').replace(/\D/g,'').slice(0,32),
    displayPhone:String(r.displayPhone||'').trim().slice(0,32),
    templateOs:String(r.templateOs||base.templateOs).trim().toLowerCase().replace(/[^a-z0-9_]/g,'_').slice(0,80)||base.templateOs,
    templateUnitv:String(r.templateUnitv||base.templateUnitv).trim().toLowerCase().replace(/[^a-z0-9_]/g,'_').slice(0,80)||base.templateUnitv,
    templateLanguage:String(r.templateLanguage||'pt_BR').trim().slice(0,16)||'pt_BR',
    utilityPrice:typeof r.utilityPrice==='number'&&r.utilityPrice>=0&&r.utilityPrice<=10?r.utilityPrice:0.035,
    fallbackLocal:r.fallbackLocal!==false,
    activatedAt:typeof r.activatedAt==='string'?r.activatedAt:'' };
}
export function whatsappOfficialMissing(cfg:WhatsappOfficialConfig, secretsReady:boolean):string[] {
  const missing:string[]=[];
  if(!cfg.wabaId) missing.push('ID da conta comercial (WABA)');
  if(!cfg.phoneNumberId) missing.push('ID do número na Meta');
  if(!cfg.templateOs) missing.push('modelo de utilidade da OS');
  if(!cfg.templateUnitv) missing.push('modelo de utilidade do UniTV');
  if(!secretsReady) missing.push('token permanente e segredos no servidor');
  return missing;
}
export function whatsappOfficialEstimate(osCount:number, noticesPerOs:number, price=0.035):number {
  return Math.round(Math.max(0,osCount)*Math.max(0,noticesPerOs)*Math.max(0,price)*100)/100;
}
export function normalizeWhatsappOfficialPhone(phone:string):string {
  let d=String(phone||'').replace(/\D/g,'');
  if((d.length===10||d.length===11)&&!d.startsWith('55')) d='55'+d;
  return d;
}
export function templateParameter(message:string):string {
  return String(message||'').replace(/[\r\n\t]+/g,' ').replace(/ {2,}/g,' ').trim().slice(0,900);
}
