const createLang=require('../../sqlite/creatings/createNewUserLang');
const getChatId=require('../../telegraf/getChatIdFromCtx');
const menu=require('./menu');

module.exports=async(ctx,db)=>{
  createLang(db,getChatId(ctx));
  await menu(ctx,db);
};
