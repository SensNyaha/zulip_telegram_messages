const log=require('../../runtime/log');
const {inc}=require('../../runtime/metrics');
async function remove(db,bot,userId,obj) {
  try { await bot.telegram.deleteMessage(userId,obj.telegram_notify_id); }
  catch(e) {
    if(!(e.response?.error_code===400 && /message to delete not found/i.test(e.response?.description||''))) {
      log('warn','notification_delete_failed',{userId,code:e.response?.error_code||0});
      inc('notification_delete_errors'); return false;
    }
  }
  db.prepare('DELETE FROM NotifiedMessages WHERE user_id=? AND telegram_notify_id=?').run(userId,obj.telegram_notify_id);
  db.prepare('DELETE FROM DuplicateNotifications WHERE user_id=? AND telegram_notify_id=?').run(userId,obj.telegram_notify_id);
  inc('notifications_deleted'); return true;
}
module.exports=remove;
