const lang=require('../../sqlite/gettings/getUserLang');
module.exports=async(ctx,db)=>{
  db.prepare('DELETE FROM DiagnosticSubscriptions WHERE user_id=?').run(ctx.from.id);
  if(ctx.session?.currentStage==='diagnostics'){ctx.session=undefined;await ctx.persistSession?.();}
  return ctx.reply(lang(db,ctx.from.id)==='eng'?'Diagnostics subscription disabled.':'Подписка на диагностику отключена.');
};
