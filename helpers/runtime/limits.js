const metrics=require('./metrics');
const getLang=require('../sqlite/gettings/getUserLang');
function number(name,fallback,min,max){const raw=process.env[name];if(raw===undefined||raw==='')return fallback;const n=Number(raw);if(!Number.isSafeInteger(n)||n<min||n>max)throw new Error('Invalid '+name);return n;}
function limiter(maxKeys=10000,clock=Date.now){
  const entries=new Map();
  return {take(key,max,ms){
    const now=clock();let e=entries.get(key);
    if(!e||e.until<=now){
      if(entries.size>=maxKeys){for(const [k,v] of entries)if(v.until<=now)entries.delete(k);}
      if(!entries.has(key)&&entries.size>=maxKeys)return false;
      e={count:0,until:now+ms};entries.set(key,e);
    }
    if(e.count>=max)return false;e.count++;return true;
  },size:()=>entries.size};
}
const buckets=limiter();
function gate(db){
  const active=new Set(),max=number('MAX_USER_HANDLERS',16,1,128);
  const perMinute=number('USER_REQUESTS_PER_MIN',20,1,1000);
  const global=number('GLOBAL_REQUESTS_PER_MIN',300,1,100000);
  return async(ctx,next)=>{
    const id=ctx.from?.id;
    if(!Number.isSafeInteger(id)||ctx.chat?.type!=='private'||ctx.chat.id!==id)return;
    const allowed=buckets.take('global',global,60000)&&buckets.take('user:'+id,perMinute,60000);
    if(!allowed||active.has(id)||active.size>=max){
      metrics.inc('updates_rejected');
      // Bounded feedback: no new outbound request for every rejected update.
      if(buckets.take('feedback:'+id,1,30000)&&buckets.take('feedback-global',20,60000)){
        const msg=getLang(db,id)==='eng'?'Busy. Please try again shortly.':'Слишком много запросов или операция ещё выполняется. Повторите позже.';
        try{if(ctx.callbackQuery)await ctx.answerCbQuery(msg);else await ctx.reply(msg);}catch{}
      }
      return;
    }
    active.add(id);metrics.set('user_handlers',active.size);
    try{return await next();}finally{active.delete(id);metrics.set('user_handlers',active.size);}
  };
}
function actionAllowed(id,kind){
  const config={verify:[number('VERIFY_REQUESTS_PER_10MIN',5,1,100),600000],diagnostics:[number('DIAGNOSTICS_REQUESTS_PER_MIN',3,1,100),60000],reply:[number('REPLY_REQUESTS_PER_MIN',15,1,1000),60000]};
  const [max,ms]=config[kind];
  const ok=buckets.take(kind+':'+id,max,ms);if(!ok)metrics.inc('action_rate_limited');return ok;
}
module.exports={number,limiter,gate,actionAllowed};
