const {request}=require('./api');
module.exports=async(c,id,reply)=>{
  let m;
  try { ({message:m}=await request(c,'messages/'+id,{apply_markdown:false})); }
  catch(e){e.replyNotSent=true;throw e;}
  if(!m||!['stream','private'].includes(m.type)){const e=new Error('Message not found or unsupported');e.replyNotSent=true;throw e;}
  const content='@_**'+m.sender_full_name+'|'+m.sender_id+'**\n'+String(m.content).split('\n').map(s=>'> '+s).join('\n')+'\n\n'+reply;
  const params=m.type==='stream'?{type:'stream',to:m.stream_id,subject:m.subject,content}:{type:'private',to:m.display_recipient.map(r=>r.id),content};
  return request(c,'messages',params,'POST');
};
