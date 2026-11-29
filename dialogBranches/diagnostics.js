const d=require('../helpers/runtime/diagnostics');
const lang=require('../helpers/sqlite/gettings/getUserLang');
module.exports=async(ctx,db)=>{
  const id=ctx.from.id,l=lang(db,id),ru=l!=='eng';
  if(!d.allowed(db,id)){ctx.session=undefined;await ctx.persistSession?.();return ctx.reply(ru?'Доступ запрещён.':'Access denied.');}
  const parsed=d.parseSchedule(ctx.message?.text);
  if(!parsed)return ctx.reply(ru?'Укажите время в формате ЧЧ:ММ и, при необходимости, часовой пояс. Например: 09:00 Europe/Samara.':'Use HH:MM and optionally an IANA timezone, e.g. 09:00 Europe/Samara.');
  d.subscribe(db,id,parsed);
  ctx.session=undefined;await ctx.persistSession?.();
  await ctx.reply((ru?'Подписка активна. Ежедневный отчёт: ':'Subscription active. Daily report: ')+parsed.time+' '+parsed.zone+'\n'+(ru?'Предупреждения приходят автоматически. /diagnosticsoff — отключить.':'Warnings are automatic. /diagnosticsoff to unsubscribe.'));
  return ctx.reply(d.report(d.current(db),l),require('../helpers/runtime/telegramHtml').options);
};
