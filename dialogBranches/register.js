const getMessage=require('../helpers/telegraf/getMessageFromCtx');
const verify=require('../helpers/zulip/verifyZuliprcConfig');
const reset=require('../helpers/telegraf/initCtxSession');
const getId=require('../helpers/telegraf/getChatIdFromCtx');
const createCredentials=require('../helpers/sqlite/creatings/createNewZulipCredentials');
const getLang=require('../helpers/sqlite/gettings/getUserLang');
const {ENTER_EMAIL,ENTER_ZULIP_URL,WRONG_CREDENTIALS,SMTHNG_WENT_WRONG,REGISTER_SUCCESS}=require('../messagesCatalog/messages.cat');
module.exports=async(ctx,db)=>{
  const id=getId(ctx),lang=getLang(db,id),stage=ctx.session.currentStageInfo;
  const text=getMessage(ctx)?.text?.trim();
  if(!text)return;
  const save=async()=>{if(ctx.persistSession)await ctx.persistSession();};
  if(stage.apiKey===null){
    stage.apiKey=text;await save();await ctx.deleteMessage().catch(()=>{});
    await ctx.reply(ENTER_EMAIL[lang]);return;
  }
  if(stage.username===null){
    if(!/^[^\s@]+@[^\s@]+$/.test(text)){await ctx.reply(ENTER_EMAIL[lang]);return;}
    stage.username=text;await save();await ctx.reply(ENTER_ZULIP_URL[lang]);return;
  }
  const credentials={...stage,realm:text};
  if(!require('../helpers/runtime/limits').actionAllowed(id,'verify'))return ctx.reply(lang==='eng'?'Too many verification attempts.':'Слишком много попыток проверки. Повторите позже.');
  if(!await verify(credentials)){await ctx.reply(WRONG_CREDENTIALS[lang]);return;}
  try{
    db.transaction(()=>{
      db.prepare('INSERT OR IGNORE INTO Users(id) VALUES (?)').run(id);
      db.prepare('INSERT OR IGNORE INTO UserFastReactions(user_id) VALUES (?)').run(id);
      db.prepare('INSERT OR IGNORE INTO FiringNotificationsStatus(user_id) VALUES (?)').run(id);
      if(!db.prepare('SELECT 1 FROM ZulipCredentials WHERE user_id=?').get(id)&&!createCredentials(db,id,credentials,true))throw new Error('Registration failed');
    })();
  }catch{await ctx.reply(SMTHNG_WENT_WRONG[lang]);return;}
  reset(ctx,true);await save();await ctx.reply(REGISTER_SUCCESS[lang]);
};
