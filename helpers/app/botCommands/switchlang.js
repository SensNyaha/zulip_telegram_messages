const getChatId=require('../../telegraf/getChatIdFromCtx');
const getLang=require('../../sqlite/gettings/getUserLang');
const switchLang=require('../../sqlite/updatings/switchUserLang');
const createLang=require('../../sqlite/creatings/createNewUserLang');
const menu=require('./menu');
const {SMTHNG_WENT_WRONG}=require('../../../messagesCatalog/messages.cat');

module.exports=async(ctx,db)=>{
  const id=getChatId(ctx);
  const lang=getLang(db,id)==='rus'?'eng':'rus';
  createLang(db,id);
  if(!switchLang(db,id,lang)){
    await ctx.reply(SMTHNG_WENT_WRONG[getLang(db,id)]);
    return;
  }
  await ctx.reply(lang==='rus'?'Выбран русский язык.':'English selected.');
  await menu(ctx,db);
};
