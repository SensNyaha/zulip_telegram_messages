const d=require('../../runtime/diagnostics');
const lang=require('../../sqlite/gettings/getUserLang');
module.exports=async(ctx,db)=>{
  const id=ctx.from.id,l=lang(db,id);
  if(!require('../../runtime/limits').actionAllowed(id,'diagnostics'))return ctx.reply(l==='eng'?'Too many requests.':'Слишком много запросов.');
  if(!d.allowed(db,id))return ctx.reply(l==='eng'?'Diagnostics is unavailable for your account.':'Диагностика недоступна для вашей учётной записи.');
  return ctx.reply(d.report(d.current(db),l),require('../../runtime/telegramHtml').options);
};
