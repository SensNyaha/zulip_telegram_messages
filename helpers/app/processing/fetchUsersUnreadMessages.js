const {request}=require('../../zulip/api');
const filter=require('./filterUsersMessagesFromResponse');
const {number}=require('../../runtime/limits');
async function page(credentials,anchor='newest',count=number('UNREAD_PAGE_SIZE',100,1,250)){
  const data=await request(credentials,'messages',{anchor,num_before:count,num_after:0,include_anchor:false,narrow:[{operator:'is',operand:'unread'}],apply_markdown:false});
  if(!Array.isArray(data.messages)||data.messages.length>count)throw new Error('Invalid unread page');
  const raw=data.messages.filter(m=>Number.isSafeInteger(m.id));
  const min=raw.reduce((n,m)=>Math.min(n,m.id),Infinity);
  const next=data.found_oldest||raw.length<count||!Number.isFinite(min)||(typeof anchor==='number'&&min>=anchor)?'newest':min;
  return {messages:filter(raw.sort((a,b)=>a.id-b.id),credentials.username),next};
}
module.exports=async(credentials,count)=> (await page(credentials,'newest',Math.min(count||100,250))).messages;
module.exports.page=page;
