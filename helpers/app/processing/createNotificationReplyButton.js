module.exports=(zulipMessageId,reaction,lang='rus')=>{
  if(!reaction)return null;
  if(reaction.type==='React'&&reaction.text_value==='ok')return {text:lang==='eng'?'Reply':'Ответить',callback_data:zulipMessageId+'___ReplyText: custom'};
  const labels=lang==='eng'
    ?{Read:'Mark as read',Reply:'Reply',React:'React'}
    :{Read:'Прочитано',Reply:'Ответить',React:'Реакция'};
  const label=labels[reaction.type]||reaction.type;
  return {
    text:reaction.type==='Read'?label:label+': '+reaction.value,
    callback_data:zulipMessageId+'___'+reaction.type+': '+reaction.text_value
  };
};
