const {request}=require('../zulip/api');
const metrics=require('./metrics');
const {number}=require('./limits');
function queueDelete(db,id,messageId){
  if(Number.isSafeInteger(messageId)&&messageId>0)db.prepare('INSERT OR IGNORE INTO TelegramCleanup(user_id,message_id) VALUES (?,?)').run(id,messageId);
}
async function cleanup(db,bot){
  for(const row of db.prepare("SELECT * FROM TelegramCleanup WHERE next_at<=unixepoch() ORDER BY next_at LIMIT 30").all()){
    try{await bot.telegram.deleteMessage(row.user_id,row.message_id);db.prepare('DELETE FROM TelegramCleanup WHERE user_id=? AND message_id=?').run(row.user_id,row.message_id);}
    catch(e){
      if(e.response?.error_code===400&&/message to delete not found/i.test(e.response?.description||''))db.prepare('DELETE FROM TelegramCleanup WHERE user_id=? AND message_id=?').run(row.user_id,row.message_id);
      else db.prepare('UPDATE TelegramCleanup SET attempts=attempts+1,next_at=unixepoch()+MIN(3600,30*(attempts+1)) WHERE user_id=? AND message_id=?').run(row.user_id,row.message_id);
    }
  }
  db.transaction(()=>{
    const expired=db.prepare('DELETE FROM TelegramCleanup WHERE created_at<unixepoch()-172800').run().changes;metrics.inc('cleanup_expired',expired);
    db.prepare("DELETE FROM MemberEvents WHERE state IN ('sent','uncertain') AND created_at<unixepoch()-2592000").run();
    db.prepare("DELETE FROM RealmMembers WHERE realm NOT IN (SELECT realm FROM ZulipCredentials)").run();
    // Drop sensitive payloads immediately for uncertain outcomes; never replay blindly.
    db.prepare("UPDATE ReplyJobs SET payload='' WHERE payload<>'' AND state IN ('failed','uncertain')").run();
    db.prepare("DELETE FROM ReplyJobs WHERE state IN ('done','failed') AND updated_at<unixepoch()-604800").run();
    db.prepare("DELETE FROM ReplyJobs WHERE rowid IN (SELECT rid FROM (SELECT rowid rid, ROW_NUMBER() OVER (PARTITION BY user_id,state ORDER BY updated_at DESC,rowid DESC) rn FROM ReplyJobs WHERE state IN ('done','failed')) WHERE rn>200)").run();
    // Uncertain records are deduplication tombstones. Keep until Zulip confirms read.
    db.prepare("DELETE FROM MemberEvents WHERE state='pending' AND created_at<unixepoch()-2592000").run();
  })();
}
async function reconcile(db,id,credentials,expectedKey){
  const valid=()=>!expectedKey||!!db.prepare('SELECT 1 FROM ZulipCredentials WHERE user_id=? AND api_key=? AND verified=1').get(id,expectedKey);
  if(!valid())return;
  // Only a positively confirmed read permits deleting delivery tombstones.
  const rows=db.prepare("SELECT zulip_message_id FROM DeliveryReservations WHERE user_id=? AND state IN ('failed','uncertain') ORDER BY checked_at LIMIT 3").all(id);
  for(const row of rows){
    db.prepare('UPDATE DeliveryReservations SET checked_at=unixepoch() WHERE user_id=? AND zulip_message_id=?').run(id,row.zulip_message_id);
    try{const r=await request(credentials,'messages/'+row.zulip_message_id);if(valid()&&r.message?.flags?.includes('read'))db.prepare('DELETE FROM DeliveryReservations WHERE user_id=? AND zulip_message_id=?').run(id,row.zulip_message_id);}catch{metrics.inc('reconcile_errors');}
  }
  const replies=db.prepare("SELECT input_id,zulip_id FROM ReplyJobs WHERE user_id=? AND state IN ('uncertain','cleanup_failed') ORDER BY updated_at LIMIT 2").all(id);
  for(const row of replies){
    db.prepare('UPDATE ReplyJobs SET updated_at=unixepoch() WHERE user_id=? AND input_id=?').run(id,row.input_id);
    try{
      const r=await request(credentials,'messages/'+row.zulip_id);
      if(valid()&&r.message?.flags?.includes('read')){
        const j=db.prepare('SELECT * FROM ReplyJobs WHERE user_id=? AND input_id=?').get(id,row.input_id);
        if(j){for(const msg of [j.state==='cleanup_failed'?j.input_id:null,j.prompt_id,j.notification_id])queueDelete(db,id,msg);db.prepare('DELETE FROM NotifiedMessages WHERE user_id=? AND zulip_message_id=?').run(id,row.zulip_id);db.prepare('DELETE FROM ReplyJobs WHERE user_id=? AND input_id=?').run(id,row.input_id);}
      }
    }catch{metrics.inc('reconcile_errors');}
  }
}
function room(db,id){
  const n=db.prepare('SELECT (SELECT count(*) FROM DeliveryReservations WHERE user_id=?)+(SELECT count(*) FROM NotifiedMessages WHERE user_id=?)+(SELECT count(*) FROM ReplyJobs WHERE user_id=? AND state NOT IN (\'done\',\'failed\')) n').get(id,id,id).n;
  return n<number('MAX_TRACKED_PER_USER',10000,100,100000);
}
module.exports={queueDelete,cleanup,reconcile,room};
