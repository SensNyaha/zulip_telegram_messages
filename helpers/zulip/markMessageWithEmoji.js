const {request}=require('./api');
module.exports=async(c,id,emoji)=>request(c,'messages/'+id+'/reactions',{emoji_name:emoji},'POST');
