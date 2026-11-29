const {inc,add,set}=require('./metrics');
const instrumented=new WeakSet();
module.exports=function instrumentTelegram(telegram){
  if(instrumented.has(telegram))return;
  instrumented.add(telegram);
  const original=telegram.callApi.bind(telegram);
  telegram.callApi=async(method,payload,options={})=>{
    const polling=method==='getUpdates';
    const prefix=polling?'telegram_long_poll':'telegram';
    add(prefix+'_active_requests',1);inc(prefix+'_requests');
    if(polling)set('telegram_poll_started_at',Date.now()/1000);
    const timeout=AbortSignal.timeout(polling?75000:20000);
    const signal=options.signal?AbortSignal.any([options.signal,timeout]):timeout;
    try{
      const data=await original(method,payload,{...options,signal});
      if(polling)set('telegram_last_poll_at',Date.now()/1000);
      return data;
    }catch(e){inc(prefix+'_request_errors');if(e.response?.error_code===429)inc('telegram_api_rate_limits');throw e;}
    finally{add(prefix+'_active_requests',-1);if(polling)set('telegram_poll_started_at',0);}
  };
};
