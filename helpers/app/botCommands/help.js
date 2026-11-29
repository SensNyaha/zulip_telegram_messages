const fs=require('node:fs/promises');
const path=require('node:path');
const getLang=require('../../sqlite/gettings/getUserLang');
const {renderHelp,options}=require('../../runtime/telegramHtml');
module.exports=async(ctx,db)=>{
  const lang=getLang(db,ctx.chat.id);
  const filename=lang==='eng'?'help.en.md':'help.md';
  const content=await fs.readFile(path.join(__dirname,'../../../',filename),'utf8');
  return ctx.reply(renderHelp(content),options);
};
