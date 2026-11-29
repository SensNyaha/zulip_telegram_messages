const fs=require('node:fs');
const path=require('node:path');
const SQLite=require('better-sqlite3');
const init=require('../sqlite/initializings/initDB');
const migrate=require('./migrate');
const {encrypt,decrypt,PREFIX}=require('./crypto');
const {normalizeRealm,allowedRealms}=require('../zulip/api');
const log=require('./log');
class ImportError extends Error{constructor(code){super(code);this.code=code;}}
const fail=code=>{throw new ImportError(code);};
const table=(db,name)=>!!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
const positive=n=>Number.isSafeInteger(n)&&n>0;
const stats=()=>({users:0,existingUsers:0,incompleteUsers:0,notifications:0,duplicates:0,legacyMemberRecords:0});
function importLegacy(db,source){
  allowedRealms();
  if(!table(source,'Users')||!table(source,'ZulipCredentials'))fail('INVALID_LEGACY_SCHEMA');
  if(table(source,'AppMeta'))fail('SOURCE_IS_NEW_FORMAT');
  if(source.pragma('quick_check',{simple:true})!=='ok')fail('SOURCE_INTEGRITY_FAILED');
  const result=stats();
  return db.transaction(()=>{
    init(db);migrate(db);
    const getCred=source.prepare('SELECT * FROM ZulipCredentials WHERE user_id=?');
    const getOptional=(name,id)=>table(source,name)?source.prepare('SELECT * FROM '+name+' WHERE user_id=?').get(id):undefined;
    const getExisting=db.prepare('SELECT 1 FROM Users WHERE id=?');
    const insertUser=db.prepare('INSERT INTO Users(id,isFrozen,notify_timeout_sec) VALUES (?,?,?)');
    const insertCred=db.prepare('INSERT INTO ZulipCredentials(user_id,api_key,username,realm,verified,failed_attempts) VALUES (?,?,?,?,?,?)');
    const addNotification=db.prepare('INSERT OR IGNORE INTO NotifiedMessages(user_id,zulip_message_id,telegram_notify_id) VALUES (?,?,?)');
    const duplicate=db.prepare('INSERT OR IGNORE INTO DuplicateNotifications(user_id,telegram_notify_id) VALUES (?,?)');
    for(const user of source.prepare('SELECT * FROM Users ORDER BY id').iterate()){
      if(!positive(user.id))fail('INVALID_LEGACY_USER');
      if(getExisting.get(user.id)){result.existingUsers++;continue;}
      const c=getCred.get(user.id);
      if(!c){result.incompleteUsers++;continue;}
      let realm;try{realm=normalizeRealm(c.realm);}catch{fail('LEGACY_REALM_NOT_ALLOWED');}
      if(typeof c.username!=='string'||!c.username.trim()||typeof c.api_key!=='string'||!c.api_key)fail('INVALID_LEGACY_CREDENTIAL');
      let payload;
      if(c.api_key.startsWith(PREFIX)){try{decrypt(c.api_key);payload=c.api_key;}catch{fail('LEGACY_KEY_MISMATCH');}}
      else payload=encrypt(c.api_key);
      const delay=Number.isSafeInteger(user.notify_timeout_sec)&&user.notify_timeout_sec>=0?user.notify_timeout_sec:300;
      insertUser.run(user.id,user.isFrozen?1:0,delay);
      insertCred.run(user.id,payload,c.username,realm,c.verified===1?1:0,Number.isSafeInteger(c.failed_attempts)&&c.failed_attempts>=0?c.failed_attempts:0);
      const lang=getOptional('Langs',user.id);
      db.prepare('INSERT OR IGNORE INTO Langs(user_id,lang) VALUES (?,?)').run(user.id,lang?.lang==='eng'?'eng':'rus');
      const status=getOptional('FiringNotificationsStatus',user.id);
      db.prepare('INSERT INTO FiringNotificationsStatus(user_id,notifyStatus) VALUES (?,?)').run(user.id,status?Number(status.notifyStatus===1):1);
      const reactions=getOptional('UserFastReactions',user.id);
      const reactionIds=[0,1,2,3].map((fallback,i)=>{
        if(!reactions)return fallback;
        const oldId=reactions['reaction_'+(i+1)];
        if(!table(source,'FastReactions'))fail('INVALID_LEGACY_REACTIONS');
        const old=source.prepare('SELECT * FROM FastReactions WHERE id=?').get(oldId);
        const current=old&&db.prepare('SELECT id FROM FastReactions WHERE type=? AND value=? AND text_value=?').get(old.type,old.value,old.text_value);
        if(!current)fail('UNSUPPORTED_LEGACY_REACTION');
        return current.id;
      });
      db.prepare('INSERT INTO UserFastReactions(user_id,reaction_1,reaction_2,reaction_3,reaction_4) VALUES (?,?,?,?,?)').run(user.id,...reactionIds);
      if(table(source,'NotifiedMessages')){
        const seen=new Set();
        for(const n of source.prepare('SELECT * FROM NotifiedMessages WHERE user_id=? ORDER BY zulip_message_id,telegram_notify_id').iterate(user.id)){
          if(!positive(n.zulip_message_id)||!positive(n.telegram_notify_id)||seen.has(n.telegram_notify_id))fail('INVALID_LEGACY_NOTIFICATION');
          seen.add(n.telegram_notify_id);
          if(addNotification.run(user.id,n.zulip_message_id,n.telegram_notify_id).changes)result.notifications++;
          else {duplicate.run(user.id,n.telegram_notify_id);result.duplicates++;}
        }
      }
      result.users++;
    }
    // Historical member IDs lacked realm information. Preserve the archive only,
    // never use it to create realm-specific events.
    if(table(source,'FiredEmployees')){
      const add=db.prepare('INSERT OR IGNORE INTO FiredEmployees(user_id,fullname,firedDate) VALUES (?,?,?)');
      for(const row of source.prepare('SELECT * FROM FiredEmployees').iterate())result.legacyMemberRecords+=add.run(row.user_id,row.fullname,row.firedDate).changes;
    }
    if(db.pragma('foreign_key_check').length)fail('DESTINATION_FOREIGN_KEY_FAILED');
    return result;
  })();
}
function run(file,dest=process.env.SQLITE_PATH||path.resolve(__dirname,'../../sqlite3.db')){
  if(!file)fail('LEGACY_FILE_REQUIRED');
  const sourcePath=fs.realpathSync(file);
  if(!fs.statSync(sourcePath).isFile())fail('LEGACY_FILE_REQUIRED');
  if(fs.existsSync(dest)&&fs.realpathSync(dest)===sourcePath)fail('SOURCE_EQUALS_DESTINATION');
  if(fs.existsSync(sourcePath+'-wal')||fs.existsSync(sourcePath+'-journal'))fail('LEGACY_SNAPSHOT_REQUIRED');
  process.umask(0o077);
  const source=new SQLite(sourcePath,{readonly:true,fileMustExist:true});
  let db;
  try{
    source.pragma('query_only=ON');source.pragma('trusted_schema=OFF');
    fs.mkdirSync(path.dirname(dest),{recursive:true});
    db=new SQLite(dest);db.pragma('foreign_keys=ON');db.pragma('secure_delete=ON');db.pragma('busy_timeout=5000');
    db.pragma('journal_mode=WAL');
    const result=source.transaction(()=>importLegacy(db,source))();
    db.pragma('wal_checkpoint(TRUNCATE)');
    if(process.platform!=='win32')fs.chmodSync(dest,0o600);
    log('info','legacy_import_completed',result);
    return result;
  }finally{db?.close();source.close();}
}
function cli(file){
  try{run(file);}
  catch(e){const code=e instanceof ImportError?e.code:typeof e.code==='string'&&/^SQLITE_[A-Z_]+$/.test(e.code)?e.code:'IMPORT_FAILED';log('error','legacy_import_failed',{code});process.exitCode=1;}
}
module.exports={importLegacy,run,cli};
