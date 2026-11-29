const getLang=require('../../sqlite/gettings/getUserLang');
const {keyboard}=require('./commandCatalog');

module.exports=async(ctx,db)=>{
  const lang=getLang(db,ctx.chat.id);
  return ctx.reply(lang==='eng'?'Choose an action:':'Выберите действие:',{
    reply_markup:{keyboard:keyboard(lang),resize_keyboard:true,is_persistent:true}
  });
};
