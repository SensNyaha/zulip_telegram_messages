// Run with the old bot stopped; source Redis is read-only.
const {execFileSync}=require('node:child_process');
const path=require('node:path');
require('dotenv').config({path:path.resolve(__dirname,'../../.env'),quiet:true});
const SQLite=require('better-sqlite3');
const init=require('../../helpers/sqlite/initializings/initDB');
const migrate=require('../../helpers/runtime/migrate');
const {sqliteStore}=require('../../helpers/runtime/sessionStore');
async function transfer(db,keys,read,prefix='telegraf:'){
  const store=sqliteStore(db);
  let imported=0,skipped=0;
  for(const k of keys){
    if(!k.startsWith(prefix)){skipped++;continue;}
    const id=k.slice(prefix.length);
    if(!/^\d+:\d+$/.test(id)){skipped++;continue;}
    const [from,chat]=id.split(':');if(from!==chat){skipped++;continue;}
    if(await store.get(id)){skipped++;continue;}
    let data;try{data=JSON.parse(await read(k));}catch{skipped++;continue;}
    if(!['register','changeapikey','changetimeout'].includes(data?.currentStage)){skipped++;continue;}
    if(data.currentStage==='register'&&(!data.currentStageInfo||typeof data.currentStageInfo!=='object')){skipped++;continue;}
    await store.set(id,data);imported++;
  }
  return {imported,skipped};
}
async function main(){
  const container=process.env.LEGACY_REDIS_CONTAINER;
  if(!container||!process.env.SQLITE_PATH)throw new Error('LEGACY_REDIS_CONTAINER and SQLITE_PATH required');
  const prefix=process.env.LEGACY_REDIS_PREFIX||'telegraf:';
  const cli=(...args)=>execFileSync('docker',['exec',container,'redis-cli','--raw',...args],{encoding:'utf8',timeout:15000,maxBuffer:16*1024*1024,stdio:['ignore','pipe','pipe']});
  if(cli('PING').trim()!=='PONG')throw new Error('Redis unavailable');
  const keys=cli('--scan','--pattern',prefix+'*').split(/\r?\n/).filter(Boolean);
  process.umask(0o077);
  const db=new SQLite(process.env.SQLITE_PATH);db.pragma('foreign_keys=ON');db.pragma('secure_delete=ON');init(db);migrate(db);
  try{console.log(JSON.stringify(await transfer(db,keys,k=>cli('GET',k),prefix)));}
  finally{db.close();}
}
if(require.main===module)main().catch(()=>{console.error('Session migration failed; source unchanged');process.exitCode=1;});
module.exports=transfer;
