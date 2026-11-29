const init=require('../../telegraf/initCtxSession');
const getId=require('../../telegraf/getChatIdFromCtx');
const exists=require('../../sqlite/checkings/isUserExist');
const {ALREADY_REGISTERED,ASK_APIKEY,ENTER_EMAIL,ENTER_ZULIP_URL}=require('../../../messagesCatalog/messages.cat');
const getLang=require('../../sqlite/gettings/getUserLang');
module.exports=async(ctx,db)=>{
  const id=getId(ctx),lang=getLang(db,id);
  if(exists(db,id)&&db.prepare('SELECT 1 FROM ZulipCredentials WHERE user_id=?').get(id)){await ctx.reply(ALREADY_REGISTERED[lang]);return;}
  init(ctx,false);
  if(ctx.session.currentStage!=='register'||!ctx.session.currentStageInfo){
    ctx.session.currentStage='register';
    ctx.session.currentStageInfo={apiKey:null,username:null,realm:null};
  }
  if(ctx.persistSession)await ctx.persistSession();
  const s=ctx.session.currentStageInfo;
  await ctx.reply((s.apiKey===null?ASK_APIKEY:s.username===null?ENTER_EMAIL:ENTER_ZULIP_URL)[lang]);
};
