const {inc,add,set}=require('./metrics');
const instrumented=new WeakSet();

// Telegraf 4 uses abort-controller, not Node's native AbortSignal.
// Bridge either implementation through its public event interface.
module.exports=function instrumentTelegram(telegram,{pollTimeout=75000,requestTimeout=20000}={}){
  if(instrumented.has(telegram))return;
  instrumented.add(telegram);
  const original=telegram.callApi.bind(telegram);
  telegram.callApi=async(method,payload,options={})=>{
    const polling=method==='getUpdates';
    const prefix=polling?'telegram_long_poll':'telegram';
    add(prefix+'_active_requests',1);inc(prefix+'_requests');
    if(polling)set('telegram_poll_started_at',Date.now()/1000);
    const controller=new AbortController();
    const source=options.signal;
    let timer,timedOut=false;
    const abort=()=>controller.abort();
    try{
      if(source?.aborted)abort();
      else source?.addEventListener('abort',abort,{once:true});
      timer=setTimeout(()=>{timedOut=true;controller.abort();},polling?pollTimeout:requestTimeout);
      timer.unref();
      const data=await original(method,payload,{...options,signal:controller.signal});
      if(polling)set('telegram_last_poll_at',Date.now()/1000);
      return data;
    }catch(e){
      if(!source?.aborted){
        inc(prefix+'_request_errors');
        if(e.response?.error_code===429)inc('telegram_api_rate_limits');
      }
      if(timedOut&&!source?.aborted){
        inc(prefix+'_timeouts');
        // Telegraf treats AbortError as a shutdown, but retries FetchError.
        const error=new Error('Telegram request deadline exceeded');
        error.name='FetchError';error.code='ETIMEDOUT';throw error;
      }
      throw e;
    }finally{
      clearTimeout(timer);
      source?.removeEventListener('abort',abort);
      add(prefix+'_active_requests',-1);
      if(polling)set('telegram_poll_started_at',0);
    }
  };
};
