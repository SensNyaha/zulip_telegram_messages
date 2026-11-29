const metrics=require('./metrics');
const jobs=new Map();
function begin(name,interval){const old=jobs.get(name);jobs.set(name,{interval,started:Date.now(),lastOk:old?.lastOk||0,failures:old?.failures||0});}
function end(name,ok){const j=jobs.get(name);if(!j)return;j.started=0;if(ok){j.lastOk=Date.now();j.failures=0;}else j.failures++;metrics.set('job_'+name+'_last_success',j.lastOk/1000);}
function status(now=Date.now()){
  const issues=[];
  for(const [name,j] of jobs){const max=Math.max(300000,j.interval*3);if(j.started&&now-j.started>max)issues.push(name+'_stalled');else if(j.failures>=2||(!j.started&&j.lastOk&&now-j.lastOk>max))issues.push(name+'_failed');}
  const {gauges:g}=metrics.snapshot();
  if(g.poll_expected_users&&g.poll_expected_since&&now/1000-Math.max(g.poll_expected_since,g.poll_last_success_at||0)>300)issues.push('zulip_poll_no_success');
  if(g.telegram_poll_started_at&&now/1000-g.telegram_poll_started_at>90)issues.push('telegram_poll_stalled');
  if(g.telegram_last_poll_at&&now/1000-g.telegram_last_poll_at>180)issues.push('telegram_poll_stale');
  return issues;
}
module.exports={begin,end,status};
