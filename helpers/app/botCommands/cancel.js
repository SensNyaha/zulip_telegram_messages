module.exports=async(ctx)=>{
  if(ctx.session?.currentStage==='replytext'&&ctx.session.currentStageInfo?.promptId)
    await ctx.telegram.deleteMessage(ctx.from.id,ctx.session.currentStageInfo.promptId).catch(()=>{});
  ctx.session=undefined;
  await ctx.persistSession?.();
};
