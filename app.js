const path=require('node:path');
const fs=require('node:fs');
const http=require('node:http');
require('dotenv').config({path:path.join(__dirname,'.env'),quiet:true});
const SQLite=require('better-sqlite3');
const {Telegraf,session}=require('telegraf');
const initDB=require('./helpers/sqlite/initializings/initDB');
const migrate=require('./helpers/runtime/migrate');
const {key}=require('./helpers/runtime/crypto');
const {sqliteStore}=require('./helpers/runtime/sessionStore');
const log=require('./helpers/runtime/log');
const metrics=require('./helpers/runtime/metrics');
const processAllUsers=require('./helpers/app/processing/processAllUsers');
const getFiredUsers=require('./helpers/app/processing/getFiredUsers');
const messageEvent=require('./helpers/app/botEvents/message');
const callbackQueryEvent=require('./helpers/app/botEvents/callbackQuery');
const {bindCommands,descriptions}=require('./helpers/app/botCommands/commandCatalog');
const diagnostics=require('./helpers/runtime/diagnostics');
const replyJobs=require('./helpers/runtime/replyJobs');
const instrumentTelegram=require('./helpers/runtime/telegram');
async function main(){
  key();
  const token=require('./helpers/runtime/secrets').read('TG_BOT_KEY');
  const testMode=process.env.BRIDGE_SELF_TEST==='1';
  if(!testMode){if(!token)throw new Error('Missing Telegram token');require('./helpers/zulip/api').allowedRealms();}
  const dbPath=process.env.SQLITE_PATH||path.join(__dirname,'sqlite3.db');
  process.umask(0o077);
  fs.mkdirSync(path.dirname(dbPath),{recursive:true});
  const db=new SQLite(dbPath);
  db.pragma('foreign_keys=ON');db.pragma('busy_timeout=5000');
  db.pragma('secure_delete=ON');db.pragma('journal_mode=WAL');
  initDB(db);migrate(db);
  if(process.platform!=='win32'&&dbPath!==':memory:') fs.chmodSync(dbPath,0o600);
  const store=sqliteStore(db);
  if(testMode){await store.set('self-test',{ok:true});if(!(await store.get('self-test'))?.ok)throw new Error('Session roundtrip failed');await store.delete('self-test');db.close();log('info','self_test_passed');return;}
  const bot=new Telegraf(token);
  instrumentTelegram(bot.telegram);
  bot.use(async(ctx,next)=>{if(ctx.chat?.type==='private'){instrumentTelegram(ctx.telegram);return next();}});
  bot.use(require('./helpers/runtime/limits').gate(db));
  bot.use(session({store}));
  bot.use(async(ctx,next)=>{
    ctx.persistSession=async()=>{
      const id=ctx.from.id+':'+ctx.chat.id;
      if(ctx.session?.currentStage)await store.set(id,ctx.session);
      else await store.delete(id);
    };
    await next();
    if(!ctx.session?.currentStage)ctx.session=undefined;
  });
  bot.use(async(ctx,next)=>{
    const draft=ctx.session?.currentStage==='replytext'&&ctx.session.currentStageInfo;
    const target=ctx.message?.reply_to_message?.message_id;
    if(draft&&target&&(target===draft.promptId||target===draft.notificationId)&&!/^\/cancel(?:@\w+)?$/.test(ctx.message?.text||''))return replyJobs.submit(ctx,db,bot);
    return next();
  });
  bindCommands(bot,name=>{
    const handler=require('./helpers/app/botCommands/'+name);
    return ctx=>handler(ctx,db);
  });
  bot.on('message',ctx=>messageEvent(ctx,db,bot));
  bot.on('callback_query',ctx=>callbackQueryEvent(ctx,db,bot));
  bot.catch(()=>{metrics.inc('bot_errors');log('error','bot_handler_failed');});
  let stopping=false,ready=false;
  const jobs=new Set(), timers=new Set();
  const jobHealth=require('./helpers/runtime/health');
  function schedule(fn,delay,name=fn.name||'worker'){
    const run=()=>{if(stopping)return;jobHealth.begin(name,delay);const job=Promise.resolve().then(()=>fn(db,bot)).then(()=>jobHealth.end(name,true)).catch(()=>{jobHealth.end(name,false);log('error','scheduled_job_failed',{name});});jobs.add(job);job.finally(()=>{jobs.delete(job);if(!stopping){const timer=setTimeout(()=>{timers.delete(timer);run();},delay);timers.add(timer);}});};
    run();
  }
  const health=http.createServer((req,res)=>{
    if(req.url==='/metrics'){res.setHeader('Content-Type','text/plain; version=0.0.4');return res.end(metrics.render());}
    if(req.url==='/healthz'){const issues=jobHealth.status();const ok=ready&&!issues.length;res.statusCode=ok?200:503;return res.end(JSON.stringify({ready:ok,issues}));}
    res.statusCode=404;res.end();
  });
  health.listen(Number(process.env.HEALTH_PORT)||8080,process.env.HEALTH_HOST||'127.0.0.1');
  async function stop(signal){
    if(stopping)return;stopping=true;ready=false;
    for(const timer of timers)clearTimeout(timer);
    try{bot.stop(signal);}catch{}
    await Promise.race([Promise.allSettled([...jobs]),new Promise(r=>setTimeout(r,20000))]);
    health.close();db.close();process.exit(0);
  }
  process.once('SIGINT',()=>stop('SIGINT'));process.once('SIGTERM',()=>stop('SIGTERM'));
  try {
    await bot.telegram.setMyCommands(descriptions('rus'));
    await bot.telegram.setMyCommands(descriptions('eng'),{language_code:'en'});
    await bot.telegram.setMyCommands(descriptions('rus'),{language_code:'ru'});
  } catch { log('warn','command_menu_update_failed'); }
  await bot.launch({},()=>{ready=true;schedule(processAllUsers,5000);schedule(getFiredUsers,3600000,'members');schedule(diagnostics.collect,30000,'diagnostic_collect');schedule(diagnostics.tick,30000,'diagnostic_delivery');schedule(replyJobs.retry,30000,'reply_retry');schedule(require('./helpers/runtime/maintenance').cleanup,30000,'maintenance');log('info','bot_started');});
}
if(require.main===module&&process.argv[2]==='--import-legacy'){require('./helpers/runtime/importLegacy').cli(process.argv[3]);}
else if(require.main===module){
  process.on('uncaughtExceptionMonitor',(_error,origin)=>log('error','fatal_process_error',{origin}));
  main().catch(()=>{log('error','startup_failed');process.exit(1);});
}
module.exports=main;
