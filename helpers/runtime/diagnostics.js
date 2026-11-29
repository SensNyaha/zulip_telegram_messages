const fs=require('node:fs');
const os=require('node:os');
const v8=require('node:v8');
const crypto=require('node:crypto');
const {monitorEventLoopDelay}=require('node:perf_hooks');
const metrics=require('./metrics');
const getLang=require('../sqlite/gettings/getUserLang');
const log=require('./log');
const runId=crypto.randomUUID();
const histogram=monitorEventLoopDelay({resolution:20});
const mb=n=>Math.round(n/1048576);
const readNumber=file=>{try{const x=fs.readFileSync(file,'utf8').trim();return x==='max'?null:Number(x);}catch{return null;}};
const limitEnv=(name,fallback)=>{const n=Number(process.env[name]);return Number.isFinite(n)&&n>0?n:fallback;};
function allowed(db,id){
  const list=(process.env.DIAGNOSTIC_USER_IDS||'').split(',').map(s=>s.trim()).filter(Boolean);
  return !!db.prepare('SELECT 1 FROM ZulipCredentials WHERE user_id=? AND verified=1').get(id)&&(!list.length||list.includes(String(id)));
}
function parseSchedule(text){
  const m=/^([01]\d|2[0-3]):([0-5]\d)(?:\s+([^\s]+))?$/.exec(String(text||'').trim());
  if(!m)return null;
  const zone=m[3]||process.env.DIAGNOSTIC_TIMEZONE||'Europe/Samara';
  try{const tz=new Intl.DateTimeFormat('en',{timeZone:zone}).resolvedOptions().timeZone;return {time:m[1]+':'+m[2],zone:tz};}catch{return null;}
}
function localClock(date,zone){
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(date).map(p=>[p.type,p.value]));
  return {day:parts.year+'-'+parts.month+'-'+parts.day,time:parts.hour+':'+parts.minute};
}
let prior=null,latest=null,peak=0,streak=0,stableKey='',started=false;
function sample(db){
  const m=process.memoryUsage(),heapLimit=v8.getHeapStatistics().heap_size_limit;
  const cgLimit=readNumber('/sys/fs/cgroup/memory.max'),cgUsed=readNumber('/sys/fs/cgroup/memory.current');
  const memoryLimit=cgLimit&&cgLimit<os.totalmem()*2?cgLimit:os.totalmem();
  const memoryUsed=cgLimit&&cgUsed!==null?cgUsed:m.rss;
  let diskFree=null,diskPct=null,dbSize=0;
  try{
    const f=db.name,st=fs.statfsSync(require('node:path').dirname(require('node:path').resolve(f)));
    diskFree=st.bavail*st.bsize;diskPct=st.blocks?100*(1-st.bavail/st.blocks):0;
    for(const suffix of ['','-wal','-shm'])try{dbSize+=fs.statSync(f+suffix).size;}catch{}
  }catch{}
  const now=Date.now(),cpu=process.cpuUsage();
  const bucket=Math.floor(now/300000)*300;
  db.prepare('INSERT OR IGNORE INTO DiagnosticSamples VALUES (?,?,?,?)').run(bucket,m.rss,m.heapUsed,runId);
  db.prepare('DELETE FROM DiagnosticSamples WHERE sample_at<?').run(bucket-604800);
  const old=db.prepare('SELECT * FROM DiagnosticSamples WHERE sample_at<=? ORDER BY sample_at DESC LIMIT 1').get(bucket-86400);
  const trend=old&&old.run_id===runId?m.rss-old.rss:null;
  const cpuPct=prior?100*((cpu.user+cpu.system)-(prior.cpu.user+prior.cpu.system))/((now-prior.now)*1000||1):0;
  const oldCounters=prior?.counters||{};
  const lag=Number.isFinite(histogram.mean)?histogram.percentile(99)/1e6:0;histogram.reset();
  const snap=metrics.snapshot(),c=snap.counters,g=snap.gauges;
  prior={now,cpu,counters:c};
  peak=Math.max(peak,m.rss);
  const counts=db.prepare(`SELECT (SELECT count(*) FROM Users) users,
    (SELECT count(*) FROM ZulipCredentials WHERE verified=1) verified,
    (SELECT count(*) FROM NotifiedMessages) notifications,
    (SELECT count(*) FROM DeliveryReservations WHERE state IN ('failed','uncertain')) deliveryIssues,
    (SELECT count(*) FROM ReplyJobs WHERE state IN ('uncertain','cleanup_failed')) replyIssues,
    (SELECT count(*) FROM TelegramCleanup) cleanupQueue`).get();
  const healthIssues=require('./health').status(now);
  const issues=[];if(healthIssues.length)issues.push('subsystems');
  if(memoryUsed/memoryLimit>=0.85)issues.push('memory');
  if(m.heapUsed/heapLimit>=0.8)issues.push('heap');
  if(lag>limitEnv('DIAGNOSTIC_LAG_MS',500))issues.push('eventloop');
  if(diskPct!==null&&(diskPct>=90||diskFree<256*1048576))issues.push('disk');
  if(g.poll_started_at&&now/1000-g.poll_started_at>limitEnv('DIAGNOSTIC_POLL_STALL_SEC',300))issues.push('poll');
  if(counts.deliveryIssues+counts.replyIssues>0)issues.push('delivery');
  for(const api of ['zulip','telegram']){
    const total=(c[api+'_requests']||0)-(oldCounters[api+'_requests']||0);
    const errors=(c[api==='zulip'?'zulip_api_errors':'telegram_request_errors']||0)-(oldCounters[api==='zulip'?'zulip_api_errors':'telegram_request_errors']||0);
    if(total>=5&&errors/total>=0.5)issues.push(api+'_errors');
  }
  if(trend!==null&&trend>=limitEnv('DIAGNOSTIC_RSS_GROWTH_MB',128)*1048576)issues.push('growth');
  const key=issues.sort().join(',');
  streak=key===latest?.rawKey?streak+1:1;
  if(streak>=2)stableKey=key;
  latest={now,runId,uptime:Math.floor(process.uptime()),rss:m.rss,heap:m.heapUsed,heapLimit,external:m.external,peak,trend,healthIssues,memoryUsed,memoryLimit,cpuPct,lag,diskFree,diskPct,dbSize,counts,c,g,rawKey:key,alertKey:stableKey};
  for(const [k,v] of Object.entries({rss_bytes:m.rss,heap_used_bytes:m.heapUsed,heap_limit_bytes:heapLimit,external_bytes:m.external,event_loop_p99_ms:lag,cpu_percent:cpuPct,memory_used_bytes:memoryUsed,memory_limit_bytes:memoryLimit,disk_free_bytes:diskFree,sqlite_bytes:dbSize,uptime_seconds:latest.uptime}))if(v!==null)metrics.set(k,v);
  return latest;
}
function report(s,lang,heading){
  const ru=lang!=='eng',t=(a,b)=>ru?a:b;
  const issues={subsystems:t('сбой фоновых подсистем','background subsystem failure'),memory:t('память контейнера','container memory'),heap:t('куча V8','V8 heap'),eventloop:t('задержка event loop','event loop lag'),disk:t('место на диске','disk space'),poll:t('затянувшийся цикл опроса','stalled polling'),delivery:t('проблемная доставка','delivery problem'),growth:t('рост RSS за сутки','24h RSS growth'),zulip_errors:t('высокая доля ошибок Zulip','high Zulip error rate'),telegram_errors:t('высокая доля ошибок Telegram','high Telegram error rate')};
  const n=k=>s.c[k]||0;
  return [heading||t('Диагностика бота','Bot diagnostics'),
    t('Состояние: ','Status: ')+(s.rawKey?s.rawKey.split(',').map(k=>issues[k]).join(', '):t('норма','normal')),
    t('Аптайм: ','Uptime: ')+Math.floor(s.uptime/86400)+'d '+Math.floor(s.uptime/3600%24)+'h '+Math.floor(s.uptime/60%60)+'m',
    'RSS: '+mb(s.rss)+' MB; peak: '+mb(s.peak)+' MB',
    t('Изменение RSS за сутки: ','24h RSS change: ')+(s.trend==null?'n/a':(s.trend>=0?'+':'')+mb(s.trend)+' MB'),
    'Heap: '+mb(s.heap)+' / '+mb(s.heapLimit)+' MB; external: '+mb(s.external)+' MB',
    t('Память: ','Memory: ')+mb(s.memoryUsed)+' / '+mb(s.memoryLimit)+' MB ('+Math.round(100*s.memoryUsed/s.memoryLimit)+'%)',
    'CPU: '+s.cpuPct.toFixed(1)+'%; event loop p99: '+s.lag.toFixed(1)+' ms',
    t('Диск свободно: ','Disk free: ')+(s.diskFree===null?'n/a':mb(s.diskFree)+' MB')+'; SQLite: '+mb(s.dbSize)+' MB',
    t('Пользователи: ','Users: ')+s.counts.users+'; '+t('активные ключи: ','verified: ')+s.counts.verified,
    t('Активные запросы Zulip / Telegram: ','Active Zulip / Telegram requests: ')+(s.g.zulip_active_requests||0)+' / '+(s.g.telegram_active_requests||0),
    t('Опросы / ошибки Zulip: ','Polls / Zulip errors: ')+n('poll_cycles')+' / '+n('zulip_api_errors'),
    t('Активные обработчики: ','Active user handlers: ')+(s.g.active_users||0),
    t('Telegram запросы / ошибки / 429: ','Telegram requests / errors / 429: ')+n('telegram_requests')+' / '+n('telegram_request_errors')+' / '+n('telegram_api_rate_limits'),
    t('Telegram long polling: ','Telegram long polling: ')+n('telegram_long_poll_requests')+' / '+n('telegram_long_poll_request_errors')+t(' ошибок',' errors'),
    t('Уведомления отправлено / удалено: ','Notifications sent / removed: ')+n('notifications_sent')+' / '+n('notifications_deleted'),
    t('Ожидающие уведомления: ','Tracked notifications: ')+s.counts.notifications,
    t('Проблемные доставки / ответы: ','Delivery / reply issues: ')+s.counts.deliveryIssues+' / '+s.counts.replyIssues,
    t('Очередь очистки / лимит накопления: ','Cleanup queue / tracking limit: ')+(s.counts.cleanupQueue||0)+' / '+n('tracking_limit'),
    t('Подсистемы: ','Subsystems: ')+(s.healthIssues?.join(', ')||t('норма','normal')),
    t('Отклонено запросов / превышений лимитов: ','Rejected updates / action limits: ')+n('updates_rejected')+' / '+n('action_rate_limited'),
    t('Счётчики с момента запуска.','Counters since process start.')].join('\n');
}
function collect(db){
  if(!started){histogram.enable();started=true;}
  return sample(db);
}
async function tick(db,bot){
  return deliver(db,bot,latest||collect(db));
}
async function deliver(db,bot,s){
  const now=new Date(s.now);
  for(const row of db.prepare('SELECT * FROM DiagnosticSubscriptions ORDER BY user_id').all()){
    if(!allowed(db,row.user_id))continue;
    const lang=getLang(db,row.user_id),ru=lang!=='eng',clock=localClock(now,row.timezone);
    const send=async text=>{try{await bot.telegram.sendMessage(row.user_id,text);return true;}catch{log('warn','diagnostic_delivery_failed',{userId:row.user_id});return false;}};
    if(row.last_run_id&&row.last_run_id!==runId){
      if(await send(report(s,lang,ru?'Бот перезапустился':'Bot restarted')))db.prepare('UPDATE DiagnosticSubscriptions SET last_run_id=? WHERE user_id=?').run(runId,row.user_id);
    }else if(!row.last_run_id)db.prepare('UPDATE DiagnosticSubscriptions SET last_run_id=? WHERE user_id=?').run(runId,row.user_id);
    if(s.alertKey!==row.alert_key&&(s.alertKey||row.alert_key)&&(!s.alertKey||!row.alert_key||s.now/1000-row.alert_at>=300)){
      if(await send(report({...s,rawKey:s.alertKey},lang,s.alertKey?(ru?'Предупреждение: состояние бота':'Warning: bot status'):(ru?'Состояние нормализовалось':'Status recovered'))))db.prepare('UPDATE DiagnosticSubscriptions SET alert_key=?,alert_at=? WHERE user_id=?').run(s.alertKey,Math.floor(s.now/1000),row.user_id);
    }
    if(clock.time>=row.report_time&&clock.day!==row.last_day){
      if(await send(report(s,lang,ru?'Ежедневный отчёт':'Daily diagnostics')))db.prepare('UPDATE DiagnosticSubscriptions SET last_day=? WHERE user_id=?').run(clock.day,row.user_id);
    }
  }
}
function subscribe(db,id,config,date=new Date()){
  const clock=localClock(date,config.zone);
  db.prepare(`INSERT INTO DiagnosticSubscriptions(user_id,report_time,timezone,last_day,last_run_id)
  VALUES (?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET report_time=excluded.report_time,timezone=excluded.timezone,last_day=excluded.last_day,last_run_id=excluded.last_run_id`).run(id,config.time,config.zone,clock.time>=config.time?clock.day:'',runId);
}
module.exports={allowed,parseSchedule,localClock,subscribe,report,sample,current:db=>latest||sample(db),collect,tick,deliver,runId};
