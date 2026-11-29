const getReaction=require('../../sqlite/gettings/getFastReactionById');
const createButton=require('./createNotificationReplyButton');
module.exports=(db,zulipMessageId,reactions,lang='rus')=>{
  if(!reactions)return {};
  const rows=[[1,2],[3,4]].map(row=>row.map(n=>createButton(zulipMessageId,getReaction(db,reactions['reaction_'+n]),lang)).filter(Boolean)).filter(row=>row.length);
  return rows.length?{reply_markup:{inline_keyboard:rows}}:{};
};
