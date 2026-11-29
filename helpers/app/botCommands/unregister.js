const getLang=require('../../sqlite/gettings/getUserLang');
const {queueDelete}=require('../../runtime/maintenance');
const {UNREGISTER_SUCCESS,NOT_REGISTERED}=require('../../../messagesCatalog/messages.cat');
module.exports=async(ctx,db)=>{
  const id=ctx.from?.id??ctx.chat.id,lang=getLang(db,id);
  const existed=!!db.prepare('SELECT 1 FROM Users WHERE id=?').get(id);
  const prompt=ctx.session?.currentStageInfo?.promptId;
  db.transaction(()=>{
    for(const row of db.prepare('SELECT telegram_notify_id FROM NotifiedMessages WHERE user_id=? UNION SELECT telegram_notify_id FROM DuplicateNotifications WHERE user_id=?').all(id,id))queueDelete(db,id,row.telegram_notify_id);
    for(const row of db.prepare('SELECT input_id,prompt_id,notification_id FROM ReplyJobs WHERE user_id=?').all(id))for(const msg of [row.input_id,row.prompt_id,row.notification_id])queueDelete(db,id,msg);
    queueDelete(db,id,prompt);
    db.prepare('DELETE FROM BotSessions WHERE id=?').run(id+':'+id);
    db.prepare('DELETE FROM Langs WHERE user_id=?').run(id);
    db.prepare('DELETE FROM DiagnosticSubscriptions WHERE user_id=?').run(id);
    db.prepare('DELETE FROM Users WHERE id=?').run(id);
  })();
  ctx.session=undefined;await ctx.persistSession?.();
  return ctx.reply((existed?UNREGISTER_SUCCESS:NOT_REGISTERED)[lang]);
};
