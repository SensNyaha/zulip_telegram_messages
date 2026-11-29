const getKeyboard=require('./createNotificationReplyKeyboard');
const getReactions=require('../../sqlite/gettings/getUserFastReactions');
const getLang=require('../../sqlite/gettings/getUserLang');
const formatTime=require('../others/formatTime');
const convertToEmoji=require('./convertToEmoji');
const log=require('../../runtime/log');
const {inc}=require('../../runtime/metrics');
function reserve(db,userId,messageId) {
  return db.transaction(()=>{
    if(db.prepare('SELECT 1 FROM NotifiedMessages WHERE user_id=? AND zulip_message_id=?').get(userId,messageId)) return false;
    return db.prepare("INSERT OR IGNORE INTO DeliveryReservations(user_id,zulip_message_id,state) VALUES (?,?,'sending')").run(userId,messageId).changes===1;
  })();
}
function textFor(msg,lang) {
  const time=formatTime(msg.timestamp*1000);
  const prefix=msg.type==='stream' ? (lang==='rus'?' отправил в ':' sent in ')+msg.display_recipient : (lang==='rus'?' отправил Вам':' sent you');
  const content=convertToEmoji(msg.sender_full_name+prefix+' ('+time+')\n\n'+msg.content);
  return content.length>3900?content.slice(0,3900)+'…':content;
}
async function processUnread(db,bot,messages,user,expectedKey) {
  const {room,queueDelete}=require('../../runtime/maintenance');
  const cap=require('../../runtime/limits').number('MAX_NOTIFICATIONS_PER_CYCLE',20,1,100);let sent=0;
  const reactions=getReactions(db,user.id), lang=getLang(db,user.id);
  for(const msg of messages) {
    if(Date.now()/1000-msg.timestamp<user.notify_timeout_sec) continue;
    if(!db.prepare('SELECT 1 FROM Users WHERE id=? AND isFrozen=0').get(user.id))return false;
    if(expectedKey&&!db.prepare('SELECT 1 FROM ZulipCredentials WHERE user_id=? AND api_key=? AND verified=1').get(user.id,expectedKey))return false;
    if(sent>=cap)return false;
    if(!room(db,user.id)){inc('tracking_limit');return false;}
    const content=textFor(msg,lang), keyboard=getKeyboard(db,msg.id,reactions,lang);
    if(!reserve(db,user.id,msg.id)) continue;
    try {
      sent++;
      const res=await bot.telegram.sendMessage(user.id,content,{...keyboard,link_preview_options:{is_disabled:true}});
      if(!db.prepare('SELECT 1 FROM Users WHERE id=?').get(user.id)||(expectedKey&&!db.prepare('SELECT 1 FROM ZulipCredentials WHERE user_id=? AND api_key=?').get(user.id,expectedKey))){
        queueDelete(db,user.id,res.message_id);
        db.prepare('DELETE FROM DeliveryReservations WHERE user_id=? AND zulip_message_id=?').run(user.id,msg.id);return false;
      }
      db.transaction(()=>{
        db.prepare('INSERT INTO NotifiedMessages(user_id,zulip_message_id,telegram_notify_id) VALUES (?,?,?)').run(user.id,msg.id,res.message_id);
        db.prepare('DELETE FROM DeliveryReservations WHERE user_id=? AND zulip_message_id=?').run(user.id,msg.id);
      })();
      inc('notifications_sent');
    } catch(e) {
      const code=e.response?.error_code;
      if(code===429) {
        db.prepare('DELETE FROM DeliveryReservations WHERE user_id=? AND zulip_message_id=?').run(user.id,msg.id);
        inc('telegram_rate_limited');
        return false;
      }
      db.prepare("UPDATE DeliveryReservations SET state=? WHERE user_id=? AND zulip_message_id=?").run(code>=400&&code<500?'failed':'uncertain',user.id,msg.id);
      log('warn','notification_delivery_failed',{userId:user.id,messageId:msg.id,code:code||0});
      inc('notification_errors');
    }
  }
  return true;
}
module.exports=processUnread;
module.exports.reserve=reserve;
