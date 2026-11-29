const {inc,add}=require('../runtime/metrics');
const {number}=require('../runtime/limits');
class ApiError extends Error {
  constructor(status,code){super('Zulip request failed');this.status=status;this.code=code;}
}
function parseOrigin(realm){
  const url=new URL(realm);
  if(url.username||url.password||url.search||url.hash||url.pathname!=='/'||url.protocol!=='https:')throw new Error('Invalid HTTPS Zulip realm');
  return url.origin;
}
function allowedRealms(){
  const entries=(process.env.ZULIP_ALLOWED_REALMS||'').split(',').map(s=>s.trim()).filter(Boolean);
  if(!entries.length)throw new Error('ZULIP_ALLOWED_REALMS must contain HTTPS origins');
  return new Set(entries.map(parseOrigin));
}
function normalizeRealm(realm){const origin=parseOrigin(realm);if(!allowedRealms().has(origin))throw new Error('Realm not allowed');return origin;}
let active=0;
async function boundedJSON(response,maxBytes){
  const length=Number(response.headers.get('content-length'));
  if(length>maxBytes){await response.body?.cancel().catch(()=>{});throw new Error('Zulip response exceeds limit');}
  const reader=response.body?.getReader();
  if(!reader)throw new Error('Missing Zulip response');
  const chunks=[];let total=0;
  try{
    while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>maxBytes){await reader.cancel();throw new Error('Zulip response exceeds limit');}chunks.push(Buffer.from(value));}
    return JSON.parse(Buffer.concat(chunks,total).toString('utf8'));
  }finally{reader.releaseLock();}
}
async function request(credentials,path,params={},method='GET',timeout=15000){
  const url=new URL(normalizeRealm(credentials.realm)+'/api/v1/'+path);
  const body=new URLSearchParams();
  for(const [k,v] of Object.entries(params))body.set(k,typeof v==='object'?JSON.stringify(v):String(v));
  if(method==='GET')url.search=body.toString();
  if(active>=number('MAX_ZULIP_REQUESTS',8,1,64)){const e=new ApiError(503,'LOCAL_BUSY');e.replyNotSent=true;inc('zulip_busy');throw e;}
  active++;add('zulip_active_requests',1);inc('zulip_requests');
  try{
    const response=await fetch(url,{method,headers:{Authorization:'Basic '+Buffer.from(credentials.username+':'+credentials.apiKey).toString('base64'),...(method==='GET'?{}:{'Content-Type':'application/x-www-form-urlencoded'})},...(method==='GET'?{}:{body}),redirect:'error',signal:AbortSignal.timeout(timeout)});
    let data;
    try{data=await boundedJSON(response,number('ZULIP_RESPONSE_MAX_BYTES',4194304,65536,16777216));}
    catch(e){if(!response.ok)throw new ApiError(response.status,'INVALID_RESPONSE');throw e;}
    if(!response.ok||data.result!=='success')throw new ApiError(response.status,data.code);
    return data;
  }catch(e){inc('zulip_api_errors');throw e;}finally{active--;add('zulip_active_requests',-1);}
}
module.exports={request,normalizeRealm,allowedRealms,ApiError,boundedJSON};
