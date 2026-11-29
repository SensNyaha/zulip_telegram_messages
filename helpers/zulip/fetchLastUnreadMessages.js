const {request}=require('./api');
module.exports=async(c,count)=>{try{return (await request(c,'messages',{anchor:'newest',num_before:count,num_after:0,narrow:[{operator:'is',operand:'unread'}]})).messages;}catch{return null;}};
