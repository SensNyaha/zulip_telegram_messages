const {request,normalizeRealm}=require('../../zulip/api');
const toRequest=require('../../zulip/convertZulipCredentialsFromDbToRequest');
const log=require('../../runtime/log');
const getLang=require('../../sqlite/gettings/getUserLang');
let busy=false;
module.exports=async(db,bot)=>{
  if(busy)return;busy=true;
  try{
    const rows=db.prepare('SELECT c.* FROM ZulipCredentials c JOIN Users u ON u.id=c.user_id WHERE c.verified=1 AND u.isFrozen=0').all();
    const groups=new Map();
    for(const c of rows){try{const realm=normalizeRealm(c.realm);if(!groups.has(realm))groups.set(realm,[]);groups.get(realm).push(c);}catch{}}
    for(const [realm,users] of groups){
      let members;
      for(const c of users){try{members=(await request(toRequest(c),'users')).members;if(Array.isArray(members))break;}catch{}}
      if(!Array.isArray(members))continue;
      db.transaction(()=>{
        const get=db.prepare('SELECT * FROM RealmMembers WHERE realm=? AND member_id=?');
        const upsert=db.prepare('INSERT INTO RealmMembers(realm,member_id,active,generation) VALUES (?,?,?,?) ON CONFLICT(realm,member_id) DO UPDATE SET active=excluded.active,generation=excluded.generation');
        const event=db.prepare('INSERT OR IGNORE INTO MemberEvents(realm,member_id,generation,user_id,fullname,created_at) VALUES (?,?,?,?,?,unixepoch())');
        for(const m of members.filter(m=>!m.is_bot&&typeof m.is_active==='boolean')){
          const old=get.get(realm,m.user_id),active=+m.is_active,changed=old?.active===1&&!active;
          const generation=(old?.generation||0)+Number(changed);
          upsert.run(realm,m.user_id,active,generation);
          if(changed)for(const c of users){
            if(!db.prepare('SELECT 1 FROM ZulipCredentials WHERE user_id=? AND api_key=? AND verified=1').get(c.user_id,c.api_key))continue;
            if(db.prepare('SELECT notifyStatus FROM FiringNotificationsStatus WHERE user_id=?').get(c.user_id)?.notifyStatus===1)event.run(realm,m.user_id,generation,c.user_id,m.full_name);
          }
        }
      })();
    }
    const pending=db.prepare("SELECT e.* FROM MemberEvents e JOIN Users u ON u.id=e.user_id JOIN FiringNotificationsStatus s ON s.user_id=u.id WHERE e.state='pending' AND u.isFrozen=0 AND s.notifyStatus=1 LIMIT 100").all();
    const update=db.prepare('UPDATE MemberEvents SET state=? WHERE realm=? AND member_id=? AND generation=? AND user_id=?');
    for(const e of pending){
      const ids=[e.realm,e.member_id,e.generation,e.user_id];
      if(!db.prepare('SELECT 1 FROM Users u JOIN ZulipCredentials c ON c.user_id=u.id WHERE u.id=? AND u.isFrozen=0 AND c.verified=1 AND c.realm=?').get(e.user_id,e.realm))continue;
      update.run('sending',...ids);
      try{const result=await bot.telegram.sendMessage(e.user_id,(getLang(db,e.user_id)==='rus'?'Учётная запись деактивирована: ':'Account deactivated: ')+e.fullname);if(!db.prepare('SELECT 1 FROM Users WHERE id=?').get(e.user_id))require('../../runtime/maintenance').queueDelete(db,e.user_id,result.message_id);update.run('sent',...ids);}
      catch(err){update.run(err.response?.error_code===429?'pending':'uncertain',...ids);log('warn','member_notification_failed',{userId:e.user_id});}
    }
  }finally{busy=false;}
};
