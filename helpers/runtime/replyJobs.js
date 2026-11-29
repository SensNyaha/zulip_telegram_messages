const {createHash}=require('node:crypto');
const {encrypt,decrypt}=require('./crypto');
const metrics=require('./metrics');
const getCredentials=require('../sqlite/gettings/getZulipCredentialsByUserId');
const toRequest=require('../zulip/convertZulipCredentialsFromDbToRequest');
const sendReply=require('../zulip/replyWithQuotedMessage');
const react=require('../zulip/markMessageWithEmoji');
const markRead=require('../zulip/markMessageIsRead');
const remove=require('../app/processing/deleteTelegramMessageAndNotification');
const getLang=require('../sqlite/gettings/getUserLang');
const {actionAllowed}=require('./limits');
const tag=c=>createHash('sha256').update(JSON.stringify([c.realm,c.username])).digest('hex');
const scope=(id,input)=>'reply:'+id+':'+input;
const active=new Set();
const getJob=(db,id,input)=>db.prepare('SELECT * FROM ReplyJobs WHERE user_id=? AND input_id=?').get(id,input);
const state=(db,j,s,sent=null)=>db.prepare('UPDATE ReplyJobs SET state=?,sent_id=COALESCE(?,sent_id),updated_at=unixepoch() WHERE user_id=? AND input_id=?').run(s,sent,j.user_id,j.input_id);
const notification=(db,id,z,t)=>db.prepare('SELECT * FROM NotifiedMessages WHERE user_id=? AND zulip_message_id=? AND telegram_notify_id=?').get(id,z,t);
async function deleteMessage(bot,id,msg){if(!msg||msg<0)return true;try{await bot.telegram.deleteMessage(id,msg);return true;}catch(e){return e.response?.error_code===400&&/message to delete not found/i.test(e.response?.description||'');}}
async function finish(db,bot,j){
  const k=j.user_id+':'+j.input_id;if(active.has(k))return false;active.add(k);
  try{
    j=getJob(db,j.user_id,j.input_id);if(!j)return false;if(j.state==='done')return true;
    if(!['sent','read','cleanup'].includes(j.state))return false;
    db.prepare('UPDATE ReplyJobs SET attempts=attempts+1,updated_at=unixepoch() WHERE user_id=? AND input_id=?').run(j.user_id,j.input_id);
    const input=await deleteMessage(bot,j.user_id,j.input_id),prompt=await deleteMessage(bot,j.user_id,j.prompt_id);
    if(j.state==='sent'){
      const c=getCredentials(db,j.user_id);if(!c?.verified||tag(c)!==j.account_tag)throw Error('Account changed');
      await markRead(toRequest(c),j.zulip_id);state(db,j,'read');
    }
    const original=await remove(db,bot,j.user_id,{telegram_notify_id:j.notification_id,zulip_message_id:j.zulip_id});
    if(original&&input&&prompt){state(db,j,'done');return true;}
    state(db,j,j.attempts+1>=120?'cleanup_failed':'cleanup');return false;
  }catch{if(j&&j.attempts+1>=120)state(db,j,'cleanup_failed');metrics.inc('reply_cleanup_errors');return false;}finally{active.delete(k);}
}
function pending(db,id,z){return db.prepare("SELECT * FROM ReplyJobs WHERE user_id=? AND zulip_id=? AND state NOT IN ('failed','done') ORDER BY updated_at DESC LIMIT 1").get(id,z);}
async function start(ctx,db,n,c){
  const ru=getLang(db,ctx.from.id)!=='eng';
  if(ctx.session?.currentStage&&ctx.session.currentStage!=='replytext')return ctx.reply(ru?'Завершите текущий диалог или нажмите «Отмена».':'Finish the current dialog or select Cancel.');
  if(pending(db,ctx.from.id,n.zulip_message_id))return ctx.reply(ru?'Для сообщения уже выполняется операция.':'An action is already pending.');
  const old=ctx.session?.currentStageInfo;if(old?.promptId)await ctx.telegram.deleteMessage(ctx.from.id,old.promptId).catch(()=>{});
  ctx.session={currentStage:'replytext',currentStageInfo:{zulipId:n.zulip_message_id,notificationId:n.telegram_notify_id,accountTag:tag(c),promptId:null,expiresAt:Date.now()+900000}};
  await ctx.persistSession?.();
  const prompt=await ctx.reply(ru?'Ответьте именно на это приглашение в течение 15 минут. /cancel — отмена.':'Reply to this prompt within 15 minutes. /cancel to cancel.',{reply_parameters:{message_id:n.telegram_notify_id,allow_sending_without_reply:true},reply_markup:{force_reply:true,input_field_placeholder:ru?'Ваш ответ':'Your reply',selective:true}});
  ctx.session.currentStageInfo.promptId=prompt.message_id;await ctx.persistSession?.();
}
async function execute(ctx,db,bot,n,c,inputId,promptId,kind,value){
  const id=n.user_id,ru=getLang(db,id)!=='eng';
  const existing=getJob(db,id,inputId)||pending(db,id,n.zulip_message_id);
  if(existing&&existing.state!=='failed'){
    if(['sent','read','cleanup','done'].includes(existing.state)){await finish(db,bot,existing);return;}
    return ctx.reply(ru?'Операция ожидает подтверждения. Повторная отправка заблокирована.':'Action pending confirmation; resend blocked.');
  }
  if(!notification(db,id,n.zulip_message_id,n.telegram_notify_id))return;
  const latest=getCredentials(db,id);if(!latest?.verified||latest.api_key!==c.api_key||tag(latest)!==tag(c))return;
  if(existing?.state==='failed')db.prepare("DELETE FROM ReplyJobs WHERE user_id=? AND input_id=? AND state='failed'").run(id,inputId);
  db.prepare("INSERT INTO ReplyJobs(user_id,input_id,zulip_id,notification_id,prompt_id,account_tag,payload,state) VALUES (?,?,?,?,?,?,?,'sending')").run(id,inputId,n.zulip_message_id,n.telegram_notify_id,promptId,tag(c),encrypt(value,scope(id,inputId)));
  const j=getJob(db,id,inputId);
  try{
    let sentId=null;
    if(kind==='Reply'||kind==='ReplyText'){const r=await sendReply(toRequest(c),n.zulip_message_id,decrypt(j.payload,scope(id,inputId)));if(!Number.isSafeInteger(r.id))throw Error('Missing sent id');sentId=r.id;}
    else if(kind==='React')await react(toRequest(c),n.zulip_message_id,value);
    db.prepare("UPDATE ReplyJobs SET state='sent',sent_id=?,payload='',updated_at=unixepoch() WHERE user_id=? AND input_id=?").run(sentId,id,inputId);
  }catch(e){
    const definite=e.replyNotSent||(e.status>=400&&e.status<500);
    state(db,j,definite?'failed':'uncertain');metrics.inc('reply_send_errors');
    return ctx.reply(definite?(ru?'Операция отклонена. Повторите позже.':'Action rejected. Retry later.'):(ru?'Отправка не подтверждена. Проверьте Zulip.':'Delivery uncertain. Check Zulip.'));
  }
  if(kind==='ReplyText'){metrics.inc('custom_replies_sent');ctx.session=undefined;await ctx.persistSession?.();}
  if(!await finish(db,bot,j))await ctx.reply(ru?'Операция принята. Отметка прочтения и очистка будут повторены.':'Action accepted. Read status and cleanup will be retried.');
}
async function submit(ctx,db,bot){
  const id=ctx.from.id,inputId=ctx.message?.message_id,text=ctx.message?.text,ru=getLang(db,id)!=='eng',d=ctx.session?.currentStageInfo,c=getCredentials(db,id);
  if(!Number.isSafeInteger(inputId)||typeof text!=='string'||!text.trim()||text.length>4096)return ctx.reply(ru?'Введите текстовый ответ.':'Enter a text reply.');
  if(!actionAllowed(id,'reply'))return ctx.reply(ru?'Слишком много ответов.':'Too many replies.');
  if(!d||!d.expiresAt||d.expiresAt<=Date.now()||!c?.verified||tag(c)!==d.accountTag){ctx.session=undefined;await ctx.persistSession?.();return ctx.reply(ru?'Диалог устарел. Откройте уведомление заново.':'Draft expired. Reopen the notification.');}
  const target=ctx.message.reply_to_message?.message_id;
  if(!Number.isSafeInteger(target)||(target!==d.promptId&&target!==d.notificationId))return ctx.reply(ru?'Ответьте непосредственно на приглашение или исходное уведомление.':'Reply directly to the prompt or original notification.');
  const n=notification(db,id,d.zulipId,d.notificationId);
  if(!n){ctx.session=undefined;await ctx.persistSession?.();return ctx.reply(ru?'Уведомление уже недоступно.':'Notification no longer available.');}
  return execute(ctx,db,bot,n,c,inputId,d.promptId,'ReplyText',text);
}
async function quick(ctx,db,bot,n,c,kind,value){return execute(ctx,db,bot,n,c,-n.telegram_notify_id,null,kind,value);}
async function retry(db,bot){for(const j of db.prepare("SELECT * FROM ReplyJobs WHERE state IN ('sent','read','cleanup') AND updated_at<=unixepoch()-30 ORDER BY updated_at LIMIT 30").all())await finish(db,bot,j);}
module.exports={start,submit,quick,retry,finish,tag};
