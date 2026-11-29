const d=require('../../runtime/diagnostics');
const lang=require('../../sqlite/gettings/getUserLang');
module.exports=async(ctx,db)=>{
  const id=ctx.from.id,ru=lang(db,id)!=='eng';
  if(!d.allowed(db,id))return ctx.reply(ru?'Диагностика недоступна для вашей учётной записи.':'Diagnostics is unavailable for your account.');
  if(ctx.session?.currentStage&&ctx.session.currentStage!=='diagnostics')return ctx.reply(ru?'Завершите текущий диалог или нажмите «Отмена».':'Finish the current dialog or select Cancel.');
  ctx.session={currentStage:'diagnostics',currentStageInfo:null};
  await ctx.persistSession?.();
  const current=db.prepare('SELECT report_time,timezone FROM DiagnosticSubscriptions WHERE user_id=?').get(id);
  const zone=process.env.DIAGNOSTIC_TIMEZONE||'Europe/Samara';
  return ctx.reply((current?(ru?'Текущая подписка: ':'Current subscription: ')+current.report_time+' '+current.timezone+'\n':'')+(ru?'Введите время ежедневного отчёта, например 09:00 '+zone+'. Можно указать другой часовой пояс (IANA). Для отключения подписки: /diagnosticsoff.':'Enter the daily report time, e.g. 09:00 '+zone+'. You may specify another IANA timezone. To unsubscribe: /diagnosticsoff.'));
};
