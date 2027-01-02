// WhatsApp oficial direto na Meta, desligado por padrão.
// Só o Dono configura/testa; envio da fila só quando ele ativar.
import { bearerToken, readJsonBody, send, type ApiRequest, type ApiResponse } from './_lib/http.js';
import { asAuthLookup, getSupabaseDeps, SUPABASE_MISSING_ERROR, verifyStaffJwt, type SupabaseDeps } from './_lib/supabase.js';
import { buildWaPayload, decryptWa, encryptWa, isBusinessTime, isStoreClosedWa, metaSend, normalizeWaPhone, parseWaConfig, waEncryptionReady, WA_APP_SECRET_AAD, WA_TOKEN_AAD, WA_VERIFY_AAD } from './_lib/whatsappOfficial.js';
type Row=Record<string,any>; const str=(v:unknown)=>typeof v==='string'?v:'';
export function createWhatsappOfficialHandler(deps:SupabaseDeps|null,env:Record<string,string|undefined>=process.env,fetchFn:typeof fetch=fetch){
 return async(req:ApiRequest,res:ApiResponse)=>{
  if(req.method!=='POST')return send(res,405,{error:'Método não permitido.'});
  if(!deps)return send(res,503,{error:SUPABASE_MISSING_ERROR});
  const token=bearerToken(req); const claims=token?verifyStaffJwt(deps,token):null;
  if(!claims)return send(res,401,{error:'Não autorizado.'});
  try{
   const caller=asAuthLookup(await deps.rpc('auth_lookup_user_by_id',{p_user_id:claims.appUserId}));
   if(!caller||caller.user.active===false||caller.user.role!==claims.appRole||caller.credential?.tokenVersion!==claims.tokenVersion||!caller.credential?.hash||caller.credential?.mustChangePin)return send(res,401,{error:'Não autorizado.'});
   const body=readJsonBody(req), action=str(body.action);
   const settingsRows=await deps.rest('settings?id=eq.1&select=whatsapp_official_config') as Row[];
   const cfg=parseWaConfig(Array.isArray(settingsRows)?settingsRows[0]?.whatsapp_official_config:null);
   let secretRow:Row|undefined;
   try{const rows=await deps.rest('whatsapp_official_secrets?id=eq.1&select=*') as Row[];secretRow=Array.isArray(rows)?rows[0]:undefined}catch{secretRow=undefined}
   const secretsReady=Boolean(secretRow?.token_ciphertext&&secretRow?.app_secret_ciphertext&&secretRow?.webhook_verify_ciphertext);
   const missing=[!cfg.wabaId&&'ID da conta comercial (WABA)',!cfg.phoneNumberId&&'ID do número na Meta',!cfg.templateOs&&'modelo da OS',!cfg.templateUnitv&&'modelo do UniTV',!secretsReady&&'token e segredos no servidor'].filter(Boolean);
   if(action==='state'){
    if(caller.user.role!=='admin')return send(res,403,{error:'WhatsApp oficial é só do Dono.'});
    let replies:Row[]=[]; try{replies=await deps.rest('whatsapp_official_replies?select=id,phone,body,received_at&order=received_at.desc&limit=10') as Row[]}catch{}
    return send(res,200,{config:cfg,secretsReady,encryptionReady:waEncryptionReady(env),missing,webhookUrl:`https://${String(req.headers['x-pdv-origin-host']||req.headers.host||'kactus-pdv.cj22233333.workers.dev').split(',')[0].trim()}/api/whatsapp-webhook`,replies:Array.isArray(replies)?replies:[]});
   }
   if(action==='saveSecrets'||action==='removeSecrets'||action==='test'){
    if(caller.user.role!=='admin')return send(res,403,{error:'WhatsApp oficial é só do Dono.'});
   }
   if(action==='saveSecrets'){
    if(!waEncryptionReady(env))return send(res,503,{error:'Falta ligar a chave de criptografia do servidor. Nada foi salvo.'});
    const accessToken=str(body.accessToken).trim(),appSecret=str(body.appSecret).trim(),verifyToken=str(body.verifyToken).trim();
    if(accessToken.length<20||appSecret.length<8||verifyToken.length<8)return send(res,400,{error:'Confira token permanente, segredo do app e código de verificação do webhook.'});
    const row={id:1,token_ciphertext:encryptWa(env,WA_TOKEN_AAD,accessToken),app_secret_ciphertext:encryptWa(env,WA_APP_SECRET_AAD,appSecret),webhook_verify_ciphertext:encryptWa(env,WA_VERIFY_AAD,verifyToken),installed_by:caller.user.id,installed_at:new Date().toISOString(),updated_at:new Date().toISOString()};
    if(!row.token_ciphertext||!row.app_secret_ciphertext||!row.webhook_verify_ciphertext)return send(res,503,{error:'Não consegui criptografar os segredos. Nada foi salvo.'});
    await deps.rest('whatsapp_official_secrets?on_conflict=id',{method:'POST',body:row,prefer:'resolution=merge-duplicates,return=minimal'});
    return send(res,200,{ok:true,secretsReady:true});
   }
   if(action==='removeSecrets'){
    if(body.confirm!==true)return send(res,400,{error:'Confirme a remoção dos segredos.'});
    await deps.rest('whatsapp_official_secrets?id=eq.1',{method:'DELETE',prefer:'return=minimal'});
    return send(res,200,{ok:true,secretsReady:false});
   }
   const accessToken=secretRow?decryptWa(env,WA_TOKEN_AAD,str(secretRow.token_ciphertext)):'';
   if(action==='test'){
    if(!cfg.enabled||cfg.mode==='desligado')return send(res,409,{error:'Oficial desligado. Ative o modo teste/oficial e salve antes do teste.'});
    if(missing.length||!accessToken)return send(res,409,{error:`Falta configurar: ${missing.join(', ')}.`});
    if(body.confirmTest!==true)return send(res,400,{error:'Confirme o envio do teste.'});
    const phone=normalizeWaPhone(str(body.phone)); if(phone.length<12)return send(res,400,{error:'Informe seu número com DDD para o teste.'});
    const id=await metaSend({phoneNumberId:cfg.phoneNumberId,token:accessToken,fetchFn,graphVersion:env.WHATSAPP_GRAPH_VERSION,payload:buildWaPayload({phone,message:'Teste do WhatsApp oficial da Kactu\u2019s: se chegou, está funcionando.',within24h:false,templateName:cfg.templateOs,language:cfg.templateLanguage})});
    return send(res,200,{ok:true,messageId:id});
   }
   if(action==='sendPending'){
    if(caller.user.role==='tecnico')return send(res,403,{error:'Envio oficial é do dono/atendente.'});
    if(!cfg.enabled||cfg.mode!=='oficial')return send(res,200,{ok:true,sent:0,skipped:'desligado'});
    if(missing.length||!accessToken)return send(res,200,{ok:true,sent:0,skipped:'incompleto',missing});
    if(isStoreClosedWa())return send(res,200,{ok:true,sent:0,skipped:'loja-fechada'});
    const rows=await deps.rest(`notifications?status=eq.pendente&phone=neq.&and=(or(claim_until.is.null,claim_until.lt.${encodeURIComponent(new Date().toISOString())}),or(claim_by.is.null,claim_by.neq.whatsapp-oficial-enviando))&select=*&order=created_at.asc&limit=20`) as Row[];
    let sent=0; const errors:string[]=[];
    for(const n of Array.isArray(rows)?rows:[]){
      const restricted=n.kind==='unitv'||n.reminder_type||String(n.id).startsWith('shof-')||n.created_by_id==='shoficina';
      if(restricted&&!isBusinessTime())continue;
      // Envio anterior incerto (Meta pode ter aceito e a gravação
      // falhou): nunca reenviar, para não duplicar para o cliente.
      if(n.claim_by==='whatsapp-oficial-enviando')continue;
      const phone=normalizeWaPhone(str(n.phone));
      const now=new Date(), until=new Date(now.getTime()+5*60000).toISOString();
      const claimed=await deps.rest(`notifications?id=eq.${encodeURIComponent(str(n.id))}&status=eq.pendente&or=(claim_until.is.null,claim_until.lt.${encodeURIComponent(now.toISOString())})`,{method:'PATCH',body:{claim_by:'whatsapp-oficial',claim_name:'WhatsApp oficial Meta',claim_at:now.toISOString(),claim_until:until},prefer:'return=representation'}) as Row[];
      if(!Array.isArray(claimed)||!claimed.length)continue;
      // Telefone ruim não trava a fila: marca o erro, segura só esta
      // mensagem por 24h e segue para as outras.
      if(phone.length<12||phone.length>13||!phone.startsWith('55')){
        const msg='Telefone inválido para WhatsApp oficial; conferir o cadastro.';
        errors.push(msg);
        await deps.rest(`notifications?id=eq.${encodeURIComponent(str(n.id))}`,{method:'PATCH',body:{official_status:'falhou',official_error:msg,auto_error:msg,claim_by:'whatsapp-oficial',claim_until:new Date(Date.now()+24*3600000).toISOString()},prefer:'return=minimal'}).catch(()=>{});
        continue;
      }
      let messageId='';
      try{
        let within=false;
        try{const conv=await deps.rest(`whatsapp_official_conversations?phone=eq.${encodeURIComponent(phone)}&select=last_inbound_at`) as Row[];const last=Array.isArray(conv)?Date.parse(str(conv[0]?.last_inbound_at)):NaN;within=Number.isFinite(last)&&Date.now()-last<24*3600000}catch{}
        // Marca "enviando" antes de chamar a Meta: se cair depois do
        // aceite e antes de gravar, a próxima rodada não reenvia.
        await deps.rest(`notifications?id=eq.${encodeURIComponent(str(n.id))}`,{method:'PATCH',body:{claim_by:'whatsapp-oficial-enviando',claim_until:new Date(Date.now()+30*60000).toISOString()},prefer:'return=minimal'});
        messageId=await metaSend({phoneNumberId:cfg.phoneNumberId,token:accessToken,fetchFn,graphVersion:env.WHATSAPP_GRAPH_VERSION,payload:buildWaPayload({phone,message:str(n.message),within24h:within,templateName:n.kind==='unitv'?cfg.templateUnitv:cfg.templateOs,language:cfg.templateLanguage})});
      }catch(e){
        const msg=e instanceof Error?e.message:'Falha no WhatsApp oficial.';
        errors.push(msg);
        if(msg.startsWith('Meta recusou')){
          // Meta recusou de verdade: seguro tentar depois, com
          // espera de 15 min e sem bloquear o resto da fila.
          await deps.rest(`notifications?id=eq.${encodeURIComponent(str(n.id))}`,{method:'PATCH',body:{official_status:'falhou',official_error:msg,auto_error:cfg.fallbackLocal?`Oficial falhou; reserva atual pode enviar. ${msg}`:msg,claim_by:cfg.fallbackLocal?null:'whatsapp-oficial',claim_name:cfg.fallbackLocal?null:'WhatsApp oficial Meta',claim_at:cfg.fallbackLocal?null:now.toISOString(),claim_until:cfg.fallbackLocal?null:new Date(Date.now()+15*60000).toISOString()},prefer:'return=minimal'}).catch(()=>{});
        }else{
          // Rede/timeout: a Meta pode ter aceito. Mantém a marca de
          // envio incerto para não duplicar; fica visível no erro.
          await deps.rest(`notifications?id=eq.${encodeURIComponent(str(n.id))}`,{method:'PATCH',body:{official_error:`Envio incerto (não reenviado para não duplicar): ${msg}`,auto_error:`Envio oficial incerto; conferir antes de reenviar. ${msg}`,claim_by:'whatsapp-oficial-enviando',claim_until:new Date(Date.now()+24*3600000).toISOString()},prefer:'return=minimal'}).catch(()=>{});
        }
        continue;
      }
      // Meta aceitou: gravar com retentativa. Se o banco falhar, a
      // marca "enviando" fica e a mensagem não é reenviada.
      let gravou=false;
      for(let tentativa=0;tentativa<3&&!gravou;tentativa++){
        try{
          await deps.rest(`notifications?id=eq.${encodeURIComponent(str(n.id))}`,{method:'PATCH',body:{status:'enviado',sent_via:'oficial',sent_at:new Date().toISOString(),official_message_id:messageId,official_status:'aceito',official_error:null,auto_error:null,claim_by:null,claim_name:null,claim_at:null,claim_until:null},prefer:'return=minimal'});
          gravou=true;
        }catch{/* tenta de novo */}
      }
      if(gravou)sent++;
      else errors.push('Meta aceitou mas não consegui gravar; mensagem marcada como envio incerto para não duplicar.');
    }
    return send(res,200,{ok:true,sent,errors});
   }
   return send(res,400,{error:'Ação desconhecida.'});
  }catch(e){return send(res,502,{error:e instanceof Error?e.message:'Falha no servidor do WhatsApp oficial.'})}
 }
}
export default createWhatsappOfficialHandler(getSupabaseDeps());
