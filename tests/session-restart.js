const SQLite=require('better-sqlite3');
const init=require('../helpers/sqlite/initializings/initDB');
const migrate=require('../helpers/runtime/migrate');
const {sqliteStore}=require('../helpers/runtime/sessionStore');
const assert=require('node:assert/strict');
(async()=>{
  const db=new SQLite(process.env.SQLITE_PATH);
  init(db);migrate(db);
  const store=sqliteStore(db);
  if(process.argv[2]==='write')await store.set('42:42',{currentStage:'register',currentStageInfo:{apiKey:'synthetic-secret',username:'synthetic@example.org',realm:null}});
  else{
    const s=await store.get('42:42');assert.equal(s.currentStage,'register');assert.equal(s.currentStageInfo.apiKey,'synthetic-secret');assert.equal(s.currentStageInfo.username,'synthetic@example.org');assert.equal(s.currentStageInfo.realm,null);
    assert.ok(!db.prepare("SELECT payload FROM BotSessions WHERE id='42:42'").get().payload.includes('synthetic-secret'));
  }
  db.close();console.log('SESSION_'+process.argv[2].toUpperCase()+'_OK');
})().catch(e=>{console.error(e.message);process.exit(1);});
