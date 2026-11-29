const {request}=require('../../zulip/api');
const remove=require('./deleteTelegramMessageAndNotification');
const getNotifications=require('../../sqlite/gettings/getAllTelegramNotifications');
const {inc}=require('../../runtime/metrics');
module.exports=async (db,bot,messages,user,credentials,expectedKey)=>{
  const valid=()=>!expectedKey||!!db.prepare('SELECT 1 FROM ZulipCredentials WHERE user_id=? AND api_key=? AND verified=1').get(user.id,expectedKey);
  if(!valid())return;
  const present=new Set(messages.map(m=>m.id));
  const duplicates=db.prepare('SELECT * FROM DuplicateNotifications WHERE user_id=? LIMIT 20').all(user.id);
  for(const duplicate of duplicates){if(!valid())return;await remove(db,bot,user.id,duplicate);}
  let checked=0;
  for(const n of getNotifications(db,user.id)) {
    if(!valid())return;
    if(present.has(n.zulip_message_id)) continue;
    if(checked++>=20) break;
    try {
      const result=await request(credentials,'messages/'+n.zulip_message_id);
      if(valid()&&result.message?.flags?.includes('read')) await remove(db,bot,user.id,n);
    } catch {inc('notification_status_errors');}
  }
};
