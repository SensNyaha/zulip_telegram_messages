const getCredentials=require('../../sqlite/gettings/getZulipCredentialsByUserId');
const getReactions=require('../../sqlite/gettings/getUserFastReactions');
const getLang=require('../../sqlite/gettings/getUserLang');
const getKeyboard=require('../processing/createNotificationReplyKeyboard');
const replyJobs=require('../../runtime/replyJobs');
const {actionAllowed}=require('../../runtime/limits');
module.exports=async(ctx,db,bot)=>{
  const q=ctx.callbackQuery;
  if(!q?.message||q.message.chat.type!=='private'||q.message.chat.id!==q.from.id)return;
  const id=q.from.id,tg=q.message.message_id;
  const match=/^(\d+)___(Read|React|Reply|ReplyText): (.+)$/.exec(q.data||'');
  const n=match&&db.prepare('SELECT * FROM NotifiedMessages WHERE user_id=? AND zulip_message_id=? AND telegram_notify_id=?').get(id,Number(match[1]),tg);
  const c=getCredentials(db,id);
  if(!n||!c?.verified||!actionAllowed(id,'reply')){await ctx.answerCbQuery('Unavailable').catch(()=>{});return;}
  const reactions=getReactions(db,id);
  const buttons=getKeyboard(db,n.zulip_message_id,reactions||{reaction_1:0,reaction_2:1,reaction_3:2,reaction_4:3},getLang(db,id)).reply_markup?.inline_keyboard.flat()||[];
  // Legacy OK-hand reaction is accepted only for users whose configured button was replaced.
  const legacy=match[2]==='React'&&match[3]==='ok'&&buttons.some(b=>b.callback_data===n.zulip_message_id+'___ReplyText: custom');
  if(!legacy&&!buttons.some(b=>b.callback_data===q.data)){await ctx.answerCbQuery('Unavailable').catch(()=>{});return;}
  await ctx.answerCbQuery().catch(()=>{});
  if(match[2]==='ReplyText')return replyJobs.start(ctx,db,n,c);
  return replyJobs.quick(ctx,db,bot,n,c,match[2],match[3]);
};
