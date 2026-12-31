import { createHmac, timingSafeEqual } from 'node:crypto';
import { secretEncryptionReady as certificateEncryptionReady, decryptSecret, encryptSecret } from './secretCrypto.js';
export const WA_KEY_ENV='WHATSAPP_OFFICIAL_ENCRYPTION_KEY';
export const WA_TOKEN_AAD='kactus-pdv:whatsapp-official:token:v1';
export const WA_APP_SECRET_AAD='kactus-pdv:whatsapp-official:app-secret:v1';
export const WA_VERIFY_AAD='kactus-pdv:whatsapp-official:webhook-verify:v1';
export interface WaConfig{enabled:boolean;mode:'desligado'|'teste'|'oficial';wabaId:string;phoneNumberId:string;displayPhone:string;templateOs:string;templateUnitv:string;templateLanguage:string;utilityPrice:number;fallbackLocal:boolean;activatedAt:string}
export function parseWaConfig(raw:unknown):WaConfig{
 const r=(raw&&typeof raw==='object'?raw:{}) as Record<string,unknown>;
 const mode=r.mode==='teste'||r.mode==='oficial'?r.mode:'desligado';
 const s=(v:unknown,n=80)=>typeof v==='string'?v.trim().slice(0,n):'';
 return {enabled:r.enabled===true&&mode!=='desligado',mode,wabaId:s(r.wabaId,32).replace(/\D/g,''),phoneNumberId:s(r.phoneNumberId,32).replace(/\D/g,''),displayPhone:s(r.displayPhone,32),templateOs:s(r.templateOs)||'kactus_aviso_os',templateUnitv:s(r.templateUnitv)||'kactus_aviso_unitv',templateLanguage:s(r.templateLanguage,16)||'pt_BR',utilityPrice:typeof r.utilityPrice==='number'&&r.utilityPrice>=0?r.utilityPrice:0.035,fallbackLocal:r.fallbackLocal!==false,activatedAt:s(r.activatedAt,40)};
}
export function waEncryptionReady(env:Record<string,string|undefined>){return certificateEncryptionReady(env,WA_KEY_ENV)}
export function encryptWa(env:Record<string,string|undefined>,aad:string,value:string){return encryptSecret(env,aad,Buffer.from(value,'utf8'),WA_KEY_ENV)}
export function decryptWa(env:Record<string,string|undefined>,aad:string,value:string){const b=decryptSecret(env,aad,value,WA_KEY_ENV);return b?b.toString('utf8'):''}
export function normalizeWaPhone(phone:string){let d=String(phone||'').replace(/\D/g,'');if((d.length===10||d.length===11)&&!d.startsWith('55'))d='55'+d;return d}
export function templateParam(message:string){return String(message||'').replace(/[\r\n\t]+/g,' ').replace(/ {2,}/g,' ').trim().slice(0,900)}
export function buildWaPayload(args:{phone:string;message:string;within24h:boolean;templateName:string;language:string}){
 const to='+'+normalizeWaPhone(args.phone);
 if(args.within24h)return{messaging_product:'whatsapp',recipient_type:'individual',to,type:'text',text:{preview_url:false,body:String(args.message).slice(0,4096)}};
 return{messaging_product:'whatsapp',recipient_type:'individual',to,type:'template',template:{name:args.templateName,language:{code:args.language||'pt_BR'},components:[{type:'body',parameters:[{type:'text',text:templateParam(args.message)}]}]}};
}
export async function metaSend(args:{phoneNumberId:string;token:string;payload:unknown;fetchFn?:typeof fetch;graphVersion?:string}){
 const f=args.fetchFn||fetch; const version=args.graphVersion||'v23.0';
 const res=await f(`https://graph.facebook.com/${version}/${encodeURIComponent(args.phoneNumberId)}/messages`,{method:'POST',headers:{Authorization:`Bearer ${args.token}`,'Content-Type':'application/json'},body:JSON.stringify(args.payload),signal:AbortSignal.timeout(20000)});
 const data=await res.json().catch(()=>({})) as Record<string,any>;
 if(!res.ok){const e=data?.error||{};throw new Error(`Meta recusou (${e.code||res.status}): ${e.message||'erro no envio oficial'}`)}
 const id=data?.messages?.[0]?.id; if(!id)throw new Error('Meta aceitou sem devolver o código da mensagem.');
 return String(id);
}
export function verifyMetaSignature(rawBody:string,signature:string,appSecret:string){
 if(!rawBody||!signature||!appSecret)return false;
 const expected='sha256='+createHmac('sha256',appSecret).update(rawBody).digest('hex');
 const a=Buffer.from(expected),b=Buffer.from(signature.trim());
 return a.length===b.length&&timingSafeEqual(a,b);
}
export function isBusinessTime(now=new Date()){
 const parts=new Intl.DateTimeFormat('en-US',{timeZone:'America/Sao_Paulo',weekday:'short',hour:'numeric',hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',minute:'2-digit'}).formatToParts(now);
 const get=(t:string)=>parts.find(p=>p.type===t)?.value||'';
 const local=`${get('year')}-${get('month')}-${get('day')}T${String(get('hour')).padStart(2,'0')}:${get('minute')}`;
 if(local>='2026-12-31T17:00'&&local<'2027-01-02T08:00')return false;
 return get('weekday')!=='Sun'&&Number(get('hour'))>=8&&Number(get('hour'))<19;
}
export function isStoreClosedWa(now=new Date()){
 const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now);
 const get=(t:string)=>parts.find(p=>p.type===t)?.value||'';
 const local=`${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
 return local>='2026-12-31T17:00'&&local<'2027-01-02T08:00';
}
