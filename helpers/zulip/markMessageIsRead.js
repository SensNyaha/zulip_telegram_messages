const {request}=require('./api');
module.exports=async(c,id)=>request(c,'messages/flags',{messages:[id],op:'add',flag:'read'},'POST');
