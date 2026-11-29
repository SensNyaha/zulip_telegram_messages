const fetchUnread = require('./fetchUsersUnreadMessages');
const getCredentials = require('../../sqlite/gettings/getAllZulipCredentials');
const toRequest = require('../../zulip/convertZulipCredentialsFromDbToRequest');
const getUser = require('../../sqlite/gettings/getUserById');
const processUnread = require('./processUnreadMessages');
const syncNotifications = require('./processTelegramNotifications');
const log = require('../../runtime/log');
const {inc,set,add} = require('../../runtime/metrics');
const cache = require('../../runtime/unreadCache');
const maintenance=require('../../runtime/maintenance');
const nextAttempt = new Map();
let busy = false;
async function processAllUsers(db,bot) {
  if(busy) {inc('poll_skipped'); return;}
  busy=true;set('poll_started_at',Date.now()/1000);
  try {
    cache.purge(db); db.prepare('DELETE FROM BotSessions WHERE expires_at>0 AND expires_at<=unixepoch()').run();
    const all=getCredentials(db);
    const ids=new Set(all.map(c=>c.user_id));for(const [id,until] of nextAttempt)if(!ids.has(id)||until<=Date.now())nextAttempt.delete(id);
    const expected=db.prepare('SELECT count(*) n FROM ZulipCredentials c JOIN Users u ON u.id=c.user_id WHERE c.verified=1 AND u.isFrozen=0').get().n;
    set('poll_expected_users',expected);
    if(expected&&!processAllUsers.expectedSince)processAllUsers.expectedSince=Date.now()/1000;
    if(!expected)processAllUsers.expectedSince=0;
    set('poll_expected_since',processAllUsers.expectedSince||0);
    const rows=all.filter(c=>c.verified===1 && (nextAttempt.get(c.user_id)||0)<=Date.now());
    const limit=Math.max(1,Math.min(32,Number(process.env.POLL_CONCURRENCY)||4));
    let cursor=0;
    await Promise.all(Array.from({length:Math.min(limit,rows.length)},async()=>{
      while(cursor<rows.length) {
        const c=rows[cursor++];
        add('active_users',1);
        try { await processUser(db,bot,c); }
        catch { log('error','user_processing_failed',{userId:c.user_id}); inc('poll_errors'); }finally{add('active_users',-1);}
      }
    }));
    inc('poll_cycles');
  } finally {busy=false;set('poll_started_at',0);}
}
async function processUser(db,bot,c) {
  const user=getUser(db,c.user_id);
  if(!user || user.isFrozen) return;
  const credentials=toRequest(c);
  let messages,next;
  try {
    const anchor=db.prepare('SELECT anchor FROM UnreadCursor WHERE user_id=?').get(user.id)?.anchor||'newest';
    ({messages,next}=await fetchUnread.page(credentials,anchor));
    db.prepare('UPDATE ZulipCredentials SET failed_attempts=0 WHERE user_id=? AND api_key=?').run(user.id,c.api_key);
    nextAttempt.delete(user.id);set('poll_last_success_at',Date.now()/1000);
  } catch(e) {
    inc('zulip_request_errors');
    const attempts=(c.failed_attempts||0)+1;
    const invalid=e.status===401;
    db.prepare('UPDATE ZulipCredentials SET failed_attempts=?,verified=CASE WHEN ? THEN 0 ELSE verified END WHERE user_id=? AND api_key=?').run(attempts,+invalid,user.id,c.api_key);
    nextAttempt.set(user.id,Date.now()+Math.min(300000,5000*2**Math.min(attempts,6)));
    log('warn','zulip_poll_failed',{userId:user.id,status:e.status||0,attempts});
    return;
  }
  const current=getUser(db,user.id);
  const latest=db.prepare('SELECT api_key,verified FROM ZulipCredentials WHERE user_id=?').get(user.id);
  if(!current || current.isFrozen || latest?.api_key!==c.api_key || latest?.verified!==1) return;
  cache.save(db,user.id,messages);
  const complete=await processUnread(db,bot,messages,current,c.api_key);
  if(complete&&db.prepare('SELECT 1 FROM ZulipCredentials WHERE user_id=? AND api_key=?').get(user.id,c.api_key)){
    if(next==='newest')db.prepare('DELETE FROM UnreadCursor WHERE user_id=?').run(user.id);
    else db.prepare('INSERT INTO UnreadCursor VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET anchor=excluded.anchor').run(user.id,next);
  }
  await maintenance.reconcile(db,user.id,credentials,c.api_key);
  if(db.prepare('SELECT 1 FROM ZulipCredentials WHERE user_id=? AND api_key=? AND verified=1').get(user.id,c.api_key))await syncNotifications(db,bot,messages,current,credentials,c.api_key);
}
module.exports=processAllUsers;
