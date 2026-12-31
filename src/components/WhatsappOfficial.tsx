import { useEffect, useState } from 'react';
import { getIdToken } from '../cloud';
import { brl, fmtDateTime } from '../store';
import { alertPopup, confirmPopup } from '../popupQueue';
import { normalizeWhatsappOfficialConfig, whatsappOfficialEstimate, whatsappOfficialMissing, type WhatsappOfficialConfig } from '../whatsappOfficial';

async function call(body:Record<string,unknown>){
 const idToken=await getIdToken(); if(!idToken)return{ok:false,data:{error:'Sessão expirada. Saia e entre novamente.'} as Record<string,any>};
 try{const res=await fetch('/api/whatsapp-official',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${idToken}`},body:JSON.stringify(body)});
 const data=await res.json().catch(()=>({})) as Record<string,any>;return{ok:res.ok,data}}catch{return{ok:false,data:{error:'Não foi possível falar com o servidor.'}}}
}
export default function WhatsappOfficial({config,save,osThisMonth,subscriptions}:{config:WhatsappOfficialConfig;save:(c:WhatsappOfficialConfig)=>void;osThisMonth:number;subscriptions:number}){
 const [cfg,setCfg]=useState(()=>normalizeWhatsappOfficialConfig(config));
 const [secretsReady,setSecretsReady]=useState<boolean|null>(null);
 const [encryptionReady,setEncryptionReady]=useState<boolean|null>(null);
 const [replies,setReplies]=useState<any[]>([]);
 const [accessToken,setAccessToken]=useState(''); const [appSecret,setAppSecret]=useState(''); const [verifyToken,setVerifyToken]=useState('');
 const [testPhone,setTestPhone]=useState(''); const [busy,setBusy]=useState(false);
 async function refresh(){const r=await call({action:'state'});if(r.ok){setSecretsReady(r.data.secretsReady===true);setEncryptionReady(r.data.encryptionReady===true);setReplies(Array.isArray(r.data.replies)?r.data.replies:[])}}
 useEffect(()=>{void refresh()},[]);
 const missing=whatsappOfficialMissing(cfg,secretsReady===true);
 function saveCfg(next=cfg){
   const normalized=normalizeWhatsappOfficialConfig({...next,enabled:next.mode!=='desligado',activatedAt:next.mode==='oficial'&&!next.activatedAt?new Date().toISOString():next.activatedAt});
   setCfg(normalized);save(normalized);
   void alertPopup(normalized.mode==='oficial'?'WhatsApp oficial ativado para a fila. A reserva atual continua como fallback se a Meta falhar.':normalized.mode==='teste'?'Modo teste salvo. A fila continua no caminho atual; só o botão de teste usa o oficial.':'WhatsApp oficial desligado e salvo. Nada envia pelo oficial; a fila segue como hoje.');
 }
 async function saveSecrets(){
   if(accessToken.trim().length<20||appSecret.trim().length<8||verifyToken.trim().length<8){void alertPopup('Confira token permanente, segredo do app e código de verificação do webhook.');return}
   setBusy(true);const r=await call({action:'saveSecrets',accessToken,appSecret,verifyToken});setBusy(false);
   setAccessToken('');setAppSecret('');setVerifyToken('');
   if(r.ok){setSecretsReady(true);void alertPopup('Segredos guardados criptografados no servidor. Eles não ficam neste aparelho nem voltam para a tela.')}else void alertPopup(String(r.data.error||'Não consegui guardar os segredos.'));
 }
 async function test(){
   if(cfg.mode==='desligado'){void alertPopup('Primeiro escolha modo teste ou oficial e salve. Por enquanto está desligado, nada foi enviado.');return}
   if(missing.length){void alertPopup(`Falta configurar: ${missing.join(', ')}.`);return}
   if(!testPhone.trim()){void alertPopup('Informe seu número com DDD para o teste.');return}
   if(!await confirmPopup(`Enviar agora um modelo de teste oficial para ${testPhone}? Pode custar ${brl(cfg.utilityPrice)}.`,'Enviar teste oficial'))return;
   setBusy(true);const r=await call({action:'test',phone:testPhone,confirmTest:true});setBusy(false);
   void alertPopup(r.ok?'Teste aceito pela Meta. Confira se chegou no seu WhatsApp.':String(r.data.error||'Meta recusou o teste.'));
 }
 return <div className="panel">
  <h2>WhatsApp oficial direto na Meta</h2>
  <p className="muted">Sem integrador e sem mensalidade de terceiro: o PDV conversa direto com a Meta. <strong>Está {cfg.mode==='oficial'?'ativado':cfg.mode==='teste'?'em modo teste':'desligado'}</strong>. Enquanto não ativar, nada envia pelo oficial e a fila segue pelo programa atual/manual.</p>
  <div className="notice">Atenção ao número: número dedicado à Cloud API pode perder o uso no aplicativo comum. Manter o mesmo número no app Business e na API (coexistência) hoje exige onboarding por parceiro/provedor da Meta. Não registre nem exclua o número atual antes de decidir isso com calma na loja.</div>
  <div className="grid-2">
   <div className="field"><label>Modo</label><select value={cfg.mode} onChange={e=>setCfg({...cfg,mode:e.target.value as WhatsappOfficialConfig['mode']})}><option value="desligado">Desligado (só deixar pronto)</option><option value="teste">Teste (fila atual, teste manual)</option><option value="oficial">Oficial na fila</option></select></div>
   <div className="field"><label>Número que vai aparecer</label><input value={cfg.displayPhone} onChange={e=>setCfg({...cfg,displayPhone:e.target.value})} placeholder="(62) 99128-2841 ou número dedicado"/></div>
   <div className="field"><label>ID da conta comercial (WABA)</label><input value={cfg.wabaId} onChange={e=>setCfg({...cfg,wabaId:e.target.value})} placeholder="Só números, vem da Meta"/></div>
   <div className="field"><label>ID do número na Meta</label><input value={cfg.phoneNumberId} onChange={e=>setCfg({...cfg,phoneNumberId:e.target.value})} placeholder="Phone number ID, não é o telefone"/></div>
   <div className="field"><label>Modelo de utilidade da OS</label><input value={cfg.templateOs} onChange={e=>setCfg({...cfg,templateOs:e.target.value})}/></div>
   <div className="field"><label>Modelo de utilidade do UniTV</label><input value={cfg.templateUnitv} onChange={e=>setCfg({...cfg,templateUnitv:e.target.value})}/></div>
   <div className="field"><label>Idioma dos modelos</label><input value={cfg.templateLanguage} onChange={e=>setCfg({...cfg,templateLanguage:e.target.value})}/></div>
   <div className="field"><label>Preço por mensagem de utilidade (R$)</label><input type="number" min={0} step="0.001" value={cfg.utilityPrice} onChange={e=>setCfg({...cfg,utilityPrice:Number(e.target.value)})}/></div>
  </div>
  <label style={{display:'flex',gap:6,alignItems:'center',marginBottom:12}}><input type="checkbox" checked={cfg.fallbackLocal} onChange={e=>setCfg({...cfg,fallbackLocal:e.target.checked})}/>Se a Meta falhar, deixar a reserva atual enviar</label>
  <button className="btn" onClick={()=>saveCfg()}>Salvar WhatsApp oficial</button>
  <h3>Segredos da Meta (só servidor)</h3>
  <p className="muted small">{secretsReady?'Segredos já guardados criptografados no servidor. Para trocar, preencha de novo.':'Nenhum segredo guardado ainda.'} Token, segredo do app e código do webhook nunca devem ir pelo chat e não ficam neste aparelho.{encryptionReady===false?' Falta ligar a chave de criptografia do servidor.':''}</p>
  <div className="grid-2">
   <div className="field"><label>Token permanente</label><input type="password" autoComplete="off" value={accessToken} onChange={e=>setAccessToken(e.target.value)} placeholder="Usuário do sistema na Meta"/></div>
   <div className="field"><label>Segredo do app</label><input type="password" autoComplete="off" value={appSecret} onChange={e=>setAppSecret(e.target.value)} placeholder="App secret"/></div>
   <div className="field"><label>Código de verificação do webhook</label><input type="password" autoComplete="off" value={verifyToken} onChange={e=>setVerifyToken(e.target.value)} placeholder="Você inventa e usa igual na Meta"/></div>
  </div>
  <div className="toolbar"><button className="btn secondary" disabled={busy} onClick={()=>void saveSecrets()}>Guardar segredos no servidor</button>
  {secretsReady&&<button className="btn ghost" disabled={busy} onClick={async()=>{if(await confirmPopup('Remover token e segredos do servidor? O oficial para de enviar até configurar de novo.','Remover segredos')){const r=await call({action:'removeSecrets',confirm:true});if(r.ok)setSecretsReady(false);void alertPopup(r.ok?'Segredos removidos.':String(r.data.error||'Não consegui remover.'))}}}>Remover segredos</button>}</div>
  <p className="small">Webhook para cadastrar na Meta: <strong>https://kactus-pdv.vercel.app/api/whatsapp-webhook</strong>, campo <strong>messages</strong>. Ele registra entregue/lido/falha e resposta do cliente; resposta abre janela de 24h para texto livre, fora dela sai modelo aprovado.</p>
  <h3>Modelos para aprovar na Meta</h3>
  <p className="small"><strong>{cfg.templateOs}</strong> e <strong>{cfg.templateUnitv}</strong>, categoria Utilidade, idioma {cfg.templateLanguage}, corpo sugerido: “Olá! {'{{1}}'}”. O PDV coloca o aviso inteiro no parâmetro. Sem promoção no texto, para continuar utilidade.</p>
  <h3>Custo estimado</h3>
  <p className="small">Base deste mês: {osThisMonth} OS e {subscriptions} assinatura(s) UniTV. A {brl(cfg.utilityPrice)} por utilidade: 1 aviso/OS {brl(whatsappOfficialEstimate(osThisMonth,1,cfg.utilityPrice))}/mês; 2 avisos/OS {brl(whatsappOfficialEstimate(osThisMonth,2,cfg.utilityPrice))}/mês; 3 avisos/OS {brl(whatsappOfficialEstimate(osThisMonth,3,cfg.utilityPrice))}/mês. Impostos e eventual mensalidade de terceiro não estão incluídos — aqui não há integrador.</p>
  {missing.length>0&&<p className="small"><strong>Falta para ativar:</strong> {missing.join(', ')}.</p>}
  <div className="toolbar"><input value={testPhone} onChange={e=>setTestPhone(e.target.value)} placeholder="Seu número para teste" style={{width:220}}/><button className="btn secondary" disabled={busy} onClick={()=>void test()}>Enviar teste oficial para mim</button></div>
  {replies.length>0&&<><h3>Respostas recentes pelo oficial</h3>{replies.map(r=><p className="small" key={r.id}>{fmtDateTime(r.received_at)} · {r.phone}: {r.body}</p>)}</>}
  <h3>Para ativar com calma na loja</h3>
  <ol className="small"><li>Decidir número dedicado ou coexistência com parceiro; não mexer no número atual antes disso.</li><li>Criar app/conta comercial na Meta, forma de pagamento e token permanente de usuário do sistema.</li><li>Aprovar os dois modelos de utilidade e cadastrar o webhook acima.</li><li>Preencher IDs e segredos aqui, salvar em modo teste e enviar teste para você.</li><li>Chegou certo: mudar para “Oficial na fila” e salvar. A reserva atual fica só se a Meta falhar.</li></ol>
 </div>;
}
