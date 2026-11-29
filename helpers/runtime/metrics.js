const counters=Object.create(null),gauges=Object.create(null);
const inc=(name,n=1)=>{counters[name]=(counters[name]||0)+n;};
const set=(name,n)=>{gauges[name]=n;};
const add=(name,n)=>set(name,(gauges[name]||0)+n);
const snapshot=()=>({counters:{...counters},gauges:{...gauges}});
const render=()=>[
  ...Object.entries(counters).map(([k,v])=>'zulip_bridge_'+k+'_total '+v),
  ...Object.entries(gauges).map(([k,v])=>'zulip_bridge_'+k+' '+v)
].join('\n')+'\n';
module.exports={inc,set,add,snapshot,render};
