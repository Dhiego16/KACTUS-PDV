// Webhook Meta: verificação GET + eventos POST assinados.
// Desligado/sem segredo: não aceita evento. Nunca envia mensagem.
import { send, type ApiRequest, type ApiResponse } from './_lib/http.js';
import { getSupabaseDeps, type SupabaseDeps } from './_lib/supabase.js';
import { decryptWa, normalizeWaPhone, verifyMetaSignature, WA_APP_SECRET_AAD, WA_VERIFY_AAD } from './_lib/whatsappOfficial.js';
export const config={api:{bodyParser:false}};
type Row=Record<string,any>; const str=(v:unknown)=>typeof v==='string'?v:'';
async function rawBody(req:ApiRequest&{rawBody?:string}):Promise<string>{
 if(typeof req.rawBody==='string')return req.rawBody;
 if(typeof req.body==='string')return req.body;
 const chunks:Buffer[]=[];
 await new Promise<void>((resolve,reject)=>{const r=req as any;if(typeof r.on!=='function')return resolve();r.on('data',(c:Buffer)=>chunks.push(Buffer.from(c)));r.on('end',resolve);r.on('error',reject)});
 return Buffer.concat(chunks).toString('utf8');
}
export function createWhatsappWebhookHandler(deps:SupabaseDeps|null,env:Record<string,string|undefined>=process.env){
 return async(req:ApiRequest&{url?:string;rawBody?:string},res:ApiResponse&{send?:(b:string)=>void})=>{
  if(!deps)return send(res,503,{error:'indisponível'});
  let secretRow:Row|undefined;
  try{const rows=await deps.rest('whatsapp_official_secrets?id=eq.1&select=*') as Row[];secretRow=Array.isArray(rows)?rows[0]:undefined}catch{}
  if(req.method==='GET'){
   const url=new URL(req.url||'/api/whatsapp-webhook','https://kactus-pdv.cj22233333.workers.dev');
   const verify=secretRow?decryptWa(env,WA_VERIFY_AAD,str(secretRow.webhook_verify_ciphertext)):'';
   if(url.searchParams.get('hub.mode')==='subscribe'&&verify&&url.searchParams.get('hub.verify_token')===verify){
     const challenge=url.searchParams.get('hub.challenge')||'';
     if(typeof res.send==='function'){res.status(200);return res.send(challenge)}
     return send(res,200,challenge as any);
   }
   return send(res,403,{error:'verificação recusada'});
  }
  if(req.method!=='POST')return send(res,405,{error:'Método não permitido.'});
  const raw=await rawBody(req);
  const appSecret=secretRow?decryptWa(env,WA_APP_SECRET_AAD,str(secretRow.app_secret_ciphertext)):'';
  const sigHeader=req.headers['x-hub-signature-256']; const signature=Array.isArray(sigHeader)?sigHeader[0]:sigHeader||'';
  if(!verifyMetaSignature(raw,signature,appSecret))return send(res,403,{error:'assinatura recusada'});
  let payload:any; try{payload=JSON.parse(raw)}catch{return send(res,400,{error:'json inválido'})}
  let falhas=0;
  for(const entry of payload?.entry||[])for(const change of entry?.changes||[]){
   const value=change?.value||{};
   for(const st of value.statuses||[]){
     const statusMap:Record<string,string>={sent:'enviado',delivered:'entregue',read:'lido',failed:'falhou'};
     const status=statusMap[str(st.status)]; if(!status||!st.id)continue;
     const at=st.timestamp?new Date(Number(st.timestamp)*1000).toISOString():new Date().toISOString();
     const body:Row={official_status:status};
     if(status==='entregue')body.official_delivered_at=at;
     if(status==='lido'){body.official_read_at=at;body.official_delivered_at=at}
     if(status==='falhou')body.official_error=str(st.errors?.[0]?.message||st.errors?.[0]?.title||'Meta informou falha na entrega.');
     await deps.rest(`notifications?official_message_id=eq.${encodeURIComponent(str(st.id))}`,{method:'PATCH',body,prefer:'return=minimal'}).catch(()=>{falhas++});
   }
   for(const msg of value.messages||[]){
     const phone=normalizeWaPhone(str(msg.from)); if(!phone||!msg.id)continue;
     const at=msg.timestamp?new Date(Number(msg.timestamp)*1000).toISOString():new Date().toISOString();
     const text=str(msg.text?.body||msg.button?.text||msg.interactive?.button_reply?.title||msg.interactive?.list_reply?.title||`[${str(msg.type)||'mensagem'} recebida]`);
     await deps.rest('whatsapp_official_conversations?on_conflict=phone',{method:'POST',body:{phone,last_inbound_at:at,last_message_id:str(msg.id),updated_at:new Date().toISOString()},prefer:'resolution=merge-duplicates,return=minimal'}).catch(()=>{falhas++});
     await deps.rest('whatsapp_official_replies?on_conflict=id',{method:'POST',body:{id:str(msg.id),phone,body:text.slice(0,2000),received_at:at},prefer:'resolution=ignore-duplicates,return=minimal'}).catch(()=>{falhas++});
   }
  }
  // Falha ao gravar responde erro para a Meta reenviar o evento
  // (as gravações são idempotentes); responder 200 perdia a
  // resposta do cliente para sempre.
  if(falhas)return send(res,500,{error:'falha ao gravar evento'});
  return send(res,200,{ok:true});
 }
}
export default createWhatsappWebhookHandler(getSupabaseDeps());
