const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const SQLite=require('better-sqlite3');
process.env.CREDENTIALS_MASTER_KEY='a'.repeat(64);
process.env.SESSION_TTL_SEC='0';
process.env.ZULIP_ALLOWED_REALMS='https://zulip.example.org';
const init=require('../helpers/sqlite/initializings/initDB');
const migrate=require('../helpers/runtime/migrate');
const {encrypt,decrypt}=require('../helpers/runtime/crypto');
const cache=require('../helpers/runtime/unreadCache');
const {sqliteStore}=require('../helpers/runtime/sessionStore');
const processUnread=require('../helpers/app/processing/processUnreadMessages');
const sync=require('../helpers/app/processing/processTelegramNotifications');
const remove=require('../helpers/app/processing/deleteTelegramMessageAndNotification');
const processUsers=require('../helpers/app/processing/processAllUsers');
const register=require('../helpers/app/botCommands/register');
const registration=require('../dialogBranches/register');
function database(file=':memory:'){
  const db=new SQLite(file);
  db.pragma('foreign_keys=ON');db.pragma('secure_delete=ON');init(db);migrate(db);return db;
}
function user(db,id=1){
  db.prepare('INSERT INTO Users(id,notify_timeout_sec) VALUES (?,0)').run(id);
  db.prepare('INSERT INTO ZulipCredentials(user_id,api_key,username,realm,verified) VALUES (?,?,?,?,1)').run(id,encrypt('key'),'user@example.org','https://zulip.example.org');
}
function msg(id=1){return {id,type:'private',timestamp:Math.floor(Date.now()/1000)-10,sender_full_name:'Tester',content:'private message',sender_email:'other@example.org'};}
function mockFetch(t,fn){const old=global.fetch;global.fetch=fn;t.after(()=>{global.fetch=old;});}
test('legacy migration encrypts credentials and reserves duplicate cleanup',()=>{
  const db=new SQLite(':memory:');init(db);
  db.prepare('INSERT INTO Users(id) VALUES (1)').run();
  db.prepare("INSERT INTO ZulipCredentials(user_id,api_key,username,realm,verified) VALUES (1,'legacy-secret','u','https://zulip.example.org',1)").run();
  db.prepare('INSERT INTO NotifiedMessages VALUES (1,5,11),(1,5,12)').run();
  migrate(db);migrate(db);
  const c=db.prepare('SELECT api_key FROM ZulipCredentials').get().api_key;
  assert.notEqual(c,'legacy-secret');assert.equal(decrypt(c),'legacy-secret');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM NotifiedMessages').get().n,1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM DuplicateNotifications').get().n,1);
  assert.throws(()=>db.prepare('INSERT INTO NotifiedMessages VALUES (1,5,13)').run());
  db.close();
});
test('encrypted unread snapshots isolated by user; tampering rejected',()=>{
  const db=database();user(db,1);user(db,2);
  cache.save(db,1,[msg()]);cache.save(db,2,[{...msg(),content:'another message'}]);
  const raw=db.prepare('SELECT payload FROM UnreadSnapshots WHERE user_id=1').get().payload;
  assert.ok(!raw.includes('private message'));assert.equal(cache.read(db,1)[0].content,'private message');
  assert.equal(cache.read(db,2)[0].content,'another message');
  assert.throws(()=>decrypt(raw,'unread:2'));
  db.prepare('UPDATE UnreadSnapshots SET expires_at=1').run();cache.purge(db);assert.deepEqual(cache.read(db,1),[]);
  db.close();
});
test('registration resumes after SQLite close and reopen, session encrypted',async(t)=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bridge-test-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'test.db');let db=database(file),store=sqliteStore(db);
  let ctx={from:{id:7},chat:{id:7},update:{message:{chat:{id:7},text:''}},reply:async()=>{},deleteMessage:async()=>{},persistSession:async()=>store.set('7:7',ctx.session)};
  await register(ctx,db);
  ctx.update.message.text='test-secret';await registration(ctx,db);
  const raw=db.prepare('SELECT payload FROM BotSessions').get().payload;assert.ok(!raw.includes('test-secret'));
  db.close();db=database(file);store=sqliteStore(db);
  ctx.session=await store.get('7:7');assert.equal(ctx.session.currentStage,'register');assert.equal(ctx.session.currentStageInfo.apiKey,'test-secret');
  await register(ctx,db);assert.equal(ctx.session.currentStageInfo.apiKey,'test-secret');
  ctx.update.message.text='u@example.org';await registration(ctx,db);db.close();
  db=database(file);store=sqliteStore(db);ctx.session=await store.get('7:7');assert.equal(ctx.session.currentStageInfo.username,'u@example.org');
  mockFetch(t,async()=>Response.json({result:'success'}));
  ctx.update.message.text='https://zulip.example.org';await registration(ctx,db);
  assert.equal(decrypt(db.prepare('SELECT api_key FROM ZulipCredentials WHERE user_id=7').get().api_key),'test-secret');
  assert.equal(ctx.session.currentStage,null);db.close();
});
test('concurrent notification attempts send once',async()=>{
  const db=database();user(db);
  let sends=0;const bot={telegram:{sendMessage:async()=>{sends++;await new Promise(r=>setTimeout(r,20));return {message_id:99};}}};
  const u={id:1,notify_timeout_sec:0};
  await Promise.all([processUnread(db,bot,[msg()],u),processUnread(db,bot,[msg()],u)]);
  assert.equal(sends,1);assert.equal(db.prepare('SELECT COUNT(*) n FROM NotifiedMessages').get().n,1);
  db.close();
});
test('ambiguous delivery is not blindly retried',async()=>{
  const db=database();user(db);let sends=0;
  const bot={telegram:{sendMessage:async()=>{sends++;throw new Error('network');}}};
  const u={id:1,notify_timeout_sec:0};
  await processUnread(db,bot,[msg()],u);await processUnread(db,bot,[msg()],u);
  assert.equal(sends,1);assert.equal(db.prepare('SELECT state FROM DeliveryReservations').get().state,'uncertain');db.close();
});
test('missing from unread list is not proof of read; removal retry retains row',async(t)=>{
  const db=database();user(db);db.prepare('INSERT INTO NotifiedMessages VALUES(1,8,99)').run();
  let read=false,deleted=0;mockFetch(t,async()=>Response.json({result:'success',message:{flags:read?['read']:[]}}));
  const bot={telegram:{deleteMessage:async()=>{deleted++;if(deleted===1)throw new Error('network');}}};
  const c={apiKey:'key',username:'u',realm:'https://zulip.example.org'};
  await sync(db,bot,[],{id:1},c);assert.equal(deleted,0);
  read=true;await sync(db,bot,[],{id:1},c);assert.equal(db.prepare('SELECT COUNT(*) n FROM NotifiedMessages').get().n,1);
  await sync(db,bot,[],{id:1},c);assert.equal(db.prepare('SELECT COUNT(*) n FROM NotifiedMessages').get().n,0);db.close();
});
test('poll cycles do not overlap; transient failure does not invalidate account',async(t)=>{
  const db=database();user(db);let calls=0;
  mockFetch(t,async()=>{calls++;await new Promise(r=>setTimeout(r,20));return Response.json({result:'error'},{status:503});});
  await Promise.all([processUsers(db,{}),processUsers(db,{})]);
  assert.equal(calls,1);const c=db.prepare('SELECT verified,failed_attempts FROM ZulipCredentials').get();
  assert.equal(c.verified,1);assert.equal(c.failed_attempts,1);db.close();
});
test('invalid master key cannot open an existing database',()=>{
  const db=database();const old=process.env.CREDENTIALS_MASTER_KEY;
  process.env.CREDENTIALS_MASTER_KEY='b'.repeat(64);
  try{assert.throws(()=>migrate(db));}finally{process.env.CREDENTIALS_MASTER_KEY=old;db.close();}
});

test('all localized menu labels and slash commands reach their handlers',async()=>{
  const {Telegraf}=require('telegraf');
  const {commands,keyboard,descriptions,bindCommands}=require('../helpers/app/botCommands/commandCatalog');
  const bot=new Telegraf('123:synthetic');
  bot.botInfo={id:123,is_bot:true,first_name:'Test',username:'bridge_test_bot'};
  const seen=[];
  bindCommands(bot,name=>async()=>{seen.push(name);});
  bot.on('text',ctx=>{seen.push('input:'+ctx.message.text);});
  let updateId=0;
  async function send(text,slash=false){
    await bot.handleUpdate({update_id:++updateId,message:{message_id:updateId,date:1,chat:{id:7,type:'private',first_name:'User'},from:{id:7,is_bot:false,first_name:'User'},text,...(slash?{entities:[{type:'bot_command',offset:0,length:text.length}]}:{})}});
  }
  for(const [name,labels] of Object.entries(commands)){
    await send(labels.rus);assert.equal(seen.at(-1),name);
    await send(labels.eng);assert.equal(seen.at(-1),name);
    await send('/'+name,true);assert.equal(seen.at(-1),name);
  }
  await send('ordinary registration input');assert.equal(seen.at(-1),'input:ordinary registration input');
  for(const lang of ['rus','eng']){
    const labels=keyboard(lang).flat();
    assert.equal(labels.length,14);
    assert.ok(labels.every(label=>!label.startsWith('/')));
    assert.equal(new Set(labels).size,labels.length);
    assert.equal(descriptions(lang).length,Object.keys(commands).length);
  }
});
test('menu defaults to Russian and refreshes after language switch',async()=>{
  const db=database();
  const menu=require('../helpers/app/botCommands/menu');
  const start=require('../helpers/app/botCommands/start');
  const switchLang=require('../helpers/app/botCommands/switchlang');
  const {keyboard}=require('../helpers/app/botCommands/commandCatalog');
  const replies=[];
  const ctx={chat:{id:7},update:{message:{chat:{id:7}}},reply:async(text,options)=>replies.push({text,options})};
  await start(ctx,db);
  assert.deepEqual(replies.at(-1).options.reply_markup.keyboard,keyboard('rus'));
  await switchLang(ctx,db);
  assert.deepEqual(replies.at(-1).options.reply_markup.keyboard,keyboard('eng'));
  await start(ctx,db);
  assert.deepEqual(replies.at(-1).options.reply_markup.keyboard,keyboard('eng'));
  await switchLang(ctx,db);
  assert.deepEqual(replies.at(-1).options.reply_markup.keyboard,keyboard('rus'));
  await menu(ctx,db);
  assert.equal(replies.at(-1).text,'Выберите действие:');
  db.close();
});
test('notification labels are localized without changing callback payload',()=>{
  const button=require('../helpers/app/processing/createNotificationReplyButton');
  for(const reaction of [{type:'Read',value:'✔',text_value:'done'},{type:'Reply',value:'OK',text_value:'OK'},{type:'React',value:'👍',text_value:'+1'}]){
    const ru=button(42,reaction,'rus'),en=button(42,reaction,'eng');
    assert.notEqual(ru.text,en.text);
    assert.equal(ru.callback_data,en.callback_data);
    assert.equal(ru.callback_data,'42___'+reaction.type+': '+reaction.text_value);
  }
});
test('help contains human-readable labels in both languages',async()=>{
  const db=database(),help=require('../helpers/app/botCommands/help');
  let message='';
  const ctx={chat:{id:7},reply:async(text)=>{message=text;}};
  await help(ctx,db);assert.match(message,/Проверить связь/);
  db.prepare("INSERT INTO Langs(user_id,lang) VALUES (7,'eng')").run();
  await help(ctx,db);assert.match(message,/Check connection/);
  db.close();
});

test('diagnostic schedule, access control, daily delivery and alert transitions',async()=>{
  const d=require('../helpers/runtime/diagnostics');
  const db=database();user(db,1);user(db,2);
  assert.equal(d.parseSchedule('25:00'),null);
  assert.equal(d.parseSchedule('09:00 Bad/Zone'),null);
  assert.deepEqual(d.parseSchedule('09:00 Europe/Samara'),{time:'09:00',zone:'Europe/Samara'});
  assert.equal(d.allowed(db,99),false);
  process.env.DIAGNOSTIC_USER_IDS='1';
  try{
    assert.equal(d.allowed(db,1),true);assert.equal(d.allowed(db,2),false);
    const morning=new Date('2026-11-29T04:30:00Z');
    d.subscribe(db,1,{time:'09:00',zone:'Europe/Samara'},morning);
    d.subscribe(db,2,{time:'09:00',zone:'Europe/Samara'},morning);
    const sent=[];
    const bot={telegram:{sendMessage:async(id,text)=>{sent.push({id,text});}}};
    const s=d.sample(db);
    const at=(iso,key='')=>({...s,now:Date.parse(iso),rawKey:key,alertKey:key});
    await d.deliver(db,bot,at('2026-11-29T04:59:00Z'));assert.equal(sent.length,0);
    await d.deliver(db,bot,at('2026-11-29T05:00:00Z'));assert.equal(sent.length,1);assert.match(sent[0].text,/Ежедневный отчёт/);
    await d.deliver(db,bot,at('2026-11-29T05:01:00Z'));assert.equal(sent.length,1);
    await d.deliver(db,bot,at('2026-11-29T05:02:00Z','memory'));assert.equal(sent.length,2);assert.match(sent[1].text,/Предупреждение/);
    await d.deliver(db,bot,at('2026-11-29T05:03:00Z','memory'));assert.equal(sent.length,2);
    await d.deliver(db,bot,at('2026-11-29T05:04:00Z'));assert.equal(sent.length,3);assert.match(sent[2].text,/нормализовалось/);
    db.prepare("UPDATE DiagnosticSubscriptions SET last_run_id='previous-run' WHERE user_id=1").run();
    await d.deliver(db,bot,at('2026-11-29T05:05:00Z'));assert.equal(sent.length,4);assert.match(sent[3].text,/перезапустился/);
    await d.deliver(db,bot,at('2026-11-30T05:00:00Z'));assert.equal(sent.length,5);
    assert.ok(sent.every(m=>m.id===1));
  }finally{delete process.env.DIAGNOSTIC_USER_IDS;db.close();}
});
test('failed daily report retries and subscription survives database reopen',async(t)=>{
  const d=require('../helpers/runtime/diagnostics');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bridge-diag-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'diag.db');let db=database(file);user(db);
  d.subscribe(db,1,{time:'09:00',zone:'UTC'},new Date('2026-11-29T08:00:00Z'));
  db.close();db=database(file);
  const s={...d.sample(db),now:Date.parse('2026-11-29T09:00:00Z'),rawKey:'',alertKey:''};
  let calls=0;const bot={telegram:{sendMessage:async()=>{if(++calls===1)throw Error('offline');}}};
  await d.deliver(db,bot,s);assert.equal(db.prepare('SELECT last_day FROM DiagnosticSubscriptions').get().last_day,'');
  await d.deliver(db,bot,s);assert.equal(db.prepare('SELECT last_day FROM DiagnosticSubscriptions').get().last_day,'2026-11-29');
  await d.deliver(db,bot,s);assert.equal(calls,2);db.close();
});
test('custom reply button replaces OK-hand reaction, retaining fast text OK',()=>{
  const button=require('../helpers/app/processing/createNotificationReplyButton');
  assert.deepEqual(button(42,{type:'React',value:'👌',text_value:'ok'},'rus'),{text:'Ответить',callback_data:'42___ReplyText: custom'});
  assert.equal(button(42,{type:'Reply',value:'OK',text_value:'OK'},'rus').callback_data,'42___Reply: OK');
});
function replyFixture(db){
  user(db);db.prepare('INSERT INTO NotifiedMessages VALUES (1,42,99)').run();
  const deleted=[],messages=[];
  const bot={telegram:{deleteMessage:async(id,msg)=>deleted.push(msg)}};
  const ctx={from:{id:1},chat:{id:1,type:'private'},telegram:bot.telegram,
    callbackQuery:{from:{id:1},message:{chat:{id:1,type:'private'},message_id:99},data:'42___ReplyText: custom'},
    answerCbQuery:async()=>{},reply:async(text,options)=>{messages.push({text,options});return {message_id:100};},
    persistSession:async()=>{const store=sqliteStore(db);if(ctx.session)await store.set('1:1',ctx.session);else await store.delete('1:1');}};
  return {ctx,bot,deleted,messages};
}
test('custom reply opens exact notification and sends, marks read, removes all three Telegram messages',async(t)=>{
  const db=database(),f=replyFixture(db);
  const callback=require('../helpers/app/botEvents/callbackQuery');
  const jobs=require('../helpers/runtime/replyJobs');
  await callback(f.ctx,db,f.bot);
  assert.equal(f.ctx.session.currentStage,'replytext');
  assert.equal(f.ctx.session.currentStageInfo.zulipId,42);
  assert.equal(f.messages[0].options.reply_parameters.message_id,99);
  f.ctx.session=await sqliteStore(db).get('1:1');
  f.ctx.message={message_id:101,text:'Мой произвольный ответ',reply_to_message:{message_id:100}};
  const calls=[];
  mockFetch(t,async(url,opt)=>{
    const endpoint=new URL(url).pathname;
    calls.push(endpoint);
    if(endpoint.endsWith('/messages/42'))return Response.json({result:'success',message:{id:42,type:'stream',stream_id:8,subject:'topic',sender_full_name:'Tester',sender_id:12,content:'original'}});
    if(endpoint.endsWith('/messages')){
      const payload=db.prepare('SELECT payload,state FROM ReplyJobs').get();
      assert.equal(payload.state,'sending');assert.ok(!payload.payload.includes('Мой произвольный ответ'));
      assert.equal(new URLSearchParams(opt.body).get('to'),'8');
      assert.match(new URLSearchParams(opt.body).get('content'),/Мой произвольный ответ/);
      return Response.json({result:'success',id:88});
    }
    assert.equal(new URLSearchParams(opt.body).get('messages'),'[42]');
    return Response.json({result:'success'});
  });
  await jobs.submit(f.ctx,db,f.bot);
  assert.deepEqual(calls,['/api/v1/messages/42','/api/v1/messages','/api/v1/messages/flags']);
  assert.deepEqual(f.deleted.sort((a,b)=>a-b),[99,100,101]);
  assert.equal(db.prepare('SELECT state,payload FROM ReplyJobs').get().state,'done');
  assert.equal(db.prepare('SELECT payload FROM ReplyJobs').get().payload,'');
  assert.equal(db.prepare('SELECT count(*) n FROM NotifiedMessages').get().n,0);
  assert.equal(await sqliteStore(db).get('1:1'),undefined);db.close();
});
test('reply sent but marking read fails: retry does not send duplicate',async(t)=>{
  const db=database(),f=replyFixture(db),jobs=require('../helpers/runtime/replyJobs');
  await require('../helpers/app/botEvents/callbackQuery')(f.ctx,db,f.bot);
  f.ctx.message={message_id:101,text:'custom',reply_to_message:{message_id:100}};
  let sends=0,reads=0;
  mockFetch(t,async(url,opt)=>{
    const endpoint=new URL(url).pathname;
    if(endpoint.endsWith('/messages/42'))return Response.json({result:'success',message:{id:42,type:'private',display_recipient:[{id:1},{id:2},{id:3}],sender_full_name:'Tester',sender_id:12,content:'original'}});
    if(endpoint.endsWith('/messages')){sends++;assert.equal(new URLSearchParams(opt.body).get('to'),'[1,2,3]');return Response.json({result:'success',id:88});}
    reads++;return reads===1?Response.json({result:'error'},{status:503}):Response.json({result:'success'});
  });
  await jobs.submit(f.ctx,db,f.bot);
  assert.equal(db.prepare('SELECT state FROM ReplyJobs').get().state,'sent');
  assert.ok(f.deleted.includes(101));assert.ok(!f.deleted.includes(99));
  await jobs.finish(db,f.bot,db.prepare('SELECT * FROM ReplyJobs').get());
  assert.equal(sends,1);assert.equal(reads,2);assert.equal(db.prepare('SELECT state FROM ReplyJobs').get().state,'done');db.close();
});
test('rejected reply stays unread and user input is retained',async(t)=>{
  const db=database(),f=replyFixture(db),jobs=require('../helpers/runtime/replyJobs');
  await require('../helpers/app/botEvents/callbackQuery')(f.ctx,db,f.bot);
  f.ctx.message={message_id:101,text:'custom',reply_to_message:{message_id:100}};
  let reads=0;
  mockFetch(t,async(url)=>{
    const endpoint=new URL(url).pathname;
    if(endpoint.endsWith('/messages/42'))return Response.json({result:'success',message:{id:42,type:'stream',stream_id:8,subject:'topic',sender_full_name:'Tester',sender_id:12,content:'original'}});
    if(endpoint.endsWith('/messages'))return Response.json({result:'error'},{status:400});
    reads++;return Response.json({result:'success'});
  });
  await jobs.submit(f.ctx,db,f.bot);
  assert.equal(reads,0);assert.equal(f.deleted.length,0);
  assert.equal(db.prepare('SELECT state FROM ReplyJobs').get().state,'failed');
  assert.equal(f.ctx.session.currentStage,'replytext');db.close();
});

test('SEC-01 rejects unlinked, expired and removed-notification drafts',async(t)=>{
  process.env.REPLY_REQUESTS_PER_MIN='1000';t.after(()=>delete process.env.REPLY_REQUESTS_PER_MIN);
  const db=database(),f=replyFixture(db),jobs=require('../helpers/runtime/replyJobs');
  await require('../helpers/app/botEvents/callbackQuery')(f.ctx,db,f.bot);
  let requests=0;mockFetch(t,async()=>{requests++;throw Error('must not send');});
  f.ctx.message={message_id:101,text:'unrelated'};await jobs.submit(f.ctx,db,f.bot);assert.equal(requests,0);
  f.ctx.message.reply_to_message={message_id:100};f.ctx.session.currentStageInfo.expiresAt=Date.now()-1;
  await jobs.submit(f.ctx,db,f.bot);assert.equal(requests,0);assert.equal(f.ctx.session,undefined);
  await require('../helpers/app/botEvents/callbackQuery')(f.ctx,db,f.bot);
  db.prepare('DELETE FROM NotifiedMessages').run();await jobs.submit(f.ctx,db,f.bot);assert.equal(requests,0);db.close();
});
test('SEC-02 limiter is bounded, resets and rejects excess user handlers',async()=>{
  const {limiter,gate}=require('../helpers/runtime/limits');let now=0;
  const l=limiter(2,()=>now);
  assert.equal(l.take('a',2,100),true);assert.equal(l.take('a',2,100),true);assert.equal(l.take('a',2,100),false);
  assert.equal(l.take('b',1,100),true);assert.equal(l.take('c',1,100),false);assert.equal(l.size(),2);
  now=101;assert.equal(l.take('c',1,100),true);
  const db=database(),g=gate(db);let release,entered=0;
  const ctx={from:{id:12345},chat:{id:12345,type:'private'},reply:async()=>{}};
  const first=g(ctx,async()=>{entered++;await new Promise(r=>release=r);});
  await g(ctx,async()=>entered++);assert.equal(entered,1);release();await first;db.close();
});
test('SEC-03 caps streamed JSON and paginates without accumulating pages',async(t)=>{
  const {boundedJSON}=require('../helpers/zulip/api');
  await assert.rejects(boundedJSON(new Response('x'.repeat(100)),50),/exceeds limit/);
  const oversized=new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array(60));c.enqueue(new Uint8Array(60));c.close();}}));
  await assert.rejects(boundedJSON(oversized,100),/exceeds limit/);
  let seen=[];mockFetch(t,async(url)=>{seen.push(new URL(url).searchParams.get('anchor'));return Response.json({result:'success',messages:[msg(4),msg(5)],found_oldest:false});});
  const page=require('../helpers/app/processing/fetchUsersUnreadMessages').page;
  const c={apiKey:'key',username:'u@example.org',realm:'https://zulip.example.org'};
  const a=await page(c,'newest',2);assert.equal(a.next,4);assert.deepEqual(seen,['newest']);
  const b=await page(c,a.next,2);assert.equal(b.next,'newest');assert.deepEqual(seen,['newest','4']);
});
test('SEC-04 empty/invalid allowlist fails closed and HTTP is rejected',()=>{
  const api=require('../helpers/zulip/api'),old=process.env.ZULIP_ALLOWED_REALMS;
  try{
    for(const v of ['', ' , ', 'http://zulip.example.org', 'https://zulip.example.org/path']){process.env.ZULIP_ALLOWED_REALMS=v;assert.throws(()=>api.allowedRealms());}
    process.env.ZULIP_ALLOWED_REALMS='https://zulip.example.org';assert.throws(()=>api.normalizeRealm('https://other.invalid'));assert.throws(()=>api.normalizeRealm('http://zulip.example.org'));
    assert.equal(api.normalizeRealm('https://zulip.example.org/'),'https://zulip.example.org');
  }finally{process.env.ZULIP_ALLOWED_REALMS=old;}
});
test('SEC-05 file secret supports existing key and rejects ambiguous configuration',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bridge-secret-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'master');fs.writeFileSync(file,'a'.repeat(64)+'\n');
  const old=process.env.CREDENTIALS_MASTER_KEY;delete process.env.CREDENTIALS_MASTER_KEY;process.env.CREDENTIALS_MASTER_KEY_FILE=file;
  try{const c=require('../helpers/runtime/crypto');assert.equal(c.key().toString('hex'),'a'.repeat(64));process.env.CREDENTIALS_MASTER_KEY=old;assert.throws(()=>c.key(),/one source/);}
  finally{delete process.env.CREDENTIALS_MASTER_KEY_FILE;process.env.CREDENTIALS_MASTER_KEY=old;}
});
test('SEC-10 quick reply shares durable deduplication and rejects forged action',async(t)=>{
  process.env.REPLY_REQUESTS_PER_MIN='1000';t.after(()=>delete process.env.REPLY_REQUESTS_PER_MIN);
  const db=database(),f=replyFixture(db),callback=require('../helpers/app/botEvents/callbackQuery');
  let posts=0,reads=0;mockFetch(t,async(url)=>{const u=new URL(url);if(u.pathname.endsWith('/messages/42'))return Response.json({result:'success',message:{id:42,type:'stream',stream_id:8,subject:'topic',sender_full_name:'Tester',sender_id:12,content:'original'}});if(u.pathname.endsWith('/messages')){posts++;return Response.json({result:'success',id:88});}reads++;return Response.json({result:'error'},{status:503});});
  f.ctx.callbackQuery.data='42___Reply: forged';await callback(f.ctx,db,f.bot);assert.equal(posts,0);
  f.ctx.callbackQuery.data='42___Reply: OK';await callback(f.ctx,db,f.bot);await callback(f.ctx,db,f.bot);
  assert.equal(posts,1);assert.equal(reads,2);assert.equal(db.prepare('SELECT state FROM ReplyJobs').get().state,'sent');db.close();
});
test('SEC-11 unregister clears encrypted session, registration and queues cleanup',async()=>{
  const db=database(),f=replyFixture(db),store=sqliteStore(db);
  await store.set('1:1',{currentStage:'register',currentStageInfo:{apiKey:'synthetic'}});
  f.ctx.session=await store.get('1:1');await require('../helpers/app/botCommands/unregister')(f.ctx,db);
  assert.equal(await store.get('1:1'),undefined);assert.equal(db.prepare('SELECT count(*) n FROM Users').get().n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM ZulipCredentials').get().n,0);
  assert.equal(db.prepare('SELECT message_id FROM TelegramCleanup').get().message_id,99);
  await require('../helpers/runtime/maintenance').cleanup(db,f.bot);assert.deepEqual(f.deleted,[99]);assert.equal(db.prepare('SELECT count(*) n FROM TelegramCleanup').get().n,0);db.close();
});
test('SEC-13 delivery tombstones survive unread and are removed after confirmed read',async(t)=>{
  const db=database();user(db);
  db.prepare("INSERT INTO DeliveryReservations(user_id,zulip_message_id,state) VALUES (1,42,'uncertain')").run();
  let read=false;mockFetch(t,async()=>Response.json({result:'success',message:{flags:read?['read']:[]}}));
  const m=require('../helpers/runtime/maintenance'),c={apiKey:'key',username:'u@example.org',realm:'https://zulip.example.org'};
  await m.reconcile(db,1,c);assert.equal(db.prepare('SELECT count(*) n FROM DeliveryReservations').get().n,1);
  read=true;await m.reconcile(db,1,c);assert.equal(db.prepare('SELECT count(*) n FROM DeliveryReservations').get().n,0);db.close();
});
test('SEC-15 failed/stalled jobs appear in diagnostics and recover',()=>{
  const h=require('../helpers/runtime/health');
  h.begin('synthetic',1000);assert.ok(h.status(Date.now()+301000).includes('synthetic_stalled'));
  h.end('synthetic',false);h.begin('synthetic',1000);h.end('synthetic',false);assert.ok(h.status().includes('synthetic_failed'));
  h.begin('synthetic',1000);h.end('synthetic',true);assert.ok(!h.status().includes('synthetic_failed'));
});

test('Telegram long polling supports legacy AbortController and distinguishes timeout from shutdown',async(t)=>{
  const http=require('node:http');
  const {Telegraf}=require('telegraf');
  const LegacyAbortController=require('abort-controller');
  const instrument=require('../helpers/runtime/telegram');
  const server=http.createServer((req,res)=>{
    let body='';req.on('data',chunk=>body+=chunk);
    req.on('end',()=>{
      if(JSON.parse(body||'{}').offset===0){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({ok:true,result:[]}));}
      // Other requests deliberately remain open until the client aborts.
    });
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
  const apiRoot='http://127.0.0.1:'+server.address().port;
  const make=timeout=>{
    const bot=new Telegraf('123:synthetic',{telegram:{apiRoot}});
    instrument(bot.telegram,{pollTimeout:timeout,requestTimeout:timeout});return bot.telegram;
  };
  const tg=make(2000),legacy=new LegacyAbortController();
  assert.deepEqual(await tg.callApi('getUpdates',{offset:0,timeout:50},legacy),[]);
  assert.deepEqual(await tg.callApi('getUpdates',{offset:0},new AbortController()),[]);
  const pending=tg.callApi('getUpdates',{offset:1},legacy);
  setTimeout(()=>legacy.abort(),20);
  await assert.rejects(pending,{name:'AbortError'});
  const timed=make(60);
  await assert.rejects(timed.callApi('getUpdates',{offset:1},new LegacyAbortController()),{name:'FetchError',code:'ETIMEDOUT'});
  const m=require('../helpers/runtime/metrics').snapshot();
  assert.equal(m.gauges.telegram_long_poll_active_requests,0);
  assert.equal(m.gauges.telegram_poll_started_at,0);
  assert.ok(m.counters.telegram_long_poll_timeouts>=1);
});

test('legacy import CLI preserves registration, settings and tracking, encrypts keys, leaves source unchanged',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bridge-legacy-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const from=path.join(dir,'old.db'),to=path.join(dir,'new.db');
  const src=new SQLite(from);init(src);
  src.prepare('INSERT INTO Users(id,isFrozen,notify_timeout_sec) VALUES (10,1,123),(20,0,50),(30,0,300)').run();
  const add=src.prepare('INSERT INTO ZulipCredentials VALUES (?,?,?,?,?,?)');
  add.run(10,'old-secret','old@example.org','https://zulip.example.org/',1,2);
  add.run(20,'old-other','old2@example.org','https://zulip.example.org',1,0);
  src.prepare("INSERT INTO Langs VALUES (10,'eng')").run();
  src.prepare('INSERT INTO UserFastReactions VALUES (10,1,0,3,2)').run();
  src.prepare('INSERT INTO FiringNotificationsStatus VALUES (10,0)').run();
  src.prepare('INSERT INTO NotifiedMessages VALUES (10,42,99),(10,42,100),(10,43,101)').run();
  src.prepare("INSERT INTO FiredEmployees VALUES (5,'Synthetic','2026-01-01')").run();src.close();
  const before=fs.readFileSync(from);
  let dest=database(to);user(dest,20);dest.close();
  const args=[path.resolve(__dirname,'../app.js'),'--import-legacy',from];
  const launch=()=>require('node:child_process').spawnSync(process.execPath,args,{env:{...process.env,SQLITE_PATH:to},encoding:'utf8'});
  const first=launch();assert.equal(first.status,0,first.stderr+first.stdout);
  const event=JSON.parse(first.stdout.trim());assert.equal(event.event,'legacy_import_completed');assert.equal(event.users,1);assert.equal(event.existingUsers,1);assert.equal(event.incompleteUsers,1);
  assert.equal(event.notifications,2);assert.equal(event.duplicates,1);
  assert.ok(!first.stdout.includes('old-secret'));
  dest=database(to);
  const c=dest.prepare('SELECT * FROM ZulipCredentials WHERE user_id=10').get();
  assert.equal(decrypt(c.api_key),'old-secret');assert.ok(c.api_key.startsWith('enc:v1:'));assert.equal(c.realm,'https://zulip.example.org');assert.equal(c.verified,1);assert.equal(c.failed_attempts,2);
  assert.equal(decrypt(dest.prepare('SELECT api_key FROM ZulipCredentials WHERE user_id=20').get().api_key),'key');
  assert.deepEqual(dest.prepare('SELECT isFrozen,notify_timeout_sec FROM Users WHERE id=10').get(),{isFrozen:1,notify_timeout_sec:123});
  assert.equal(dest.prepare('SELECT lang FROM Langs WHERE user_id=10').get().lang,'eng');
  assert.equal(dest.prepare('SELECT reaction_1 FROM UserFastReactions WHERE user_id=10').get().reaction_1,1);
  assert.equal(dest.prepare('SELECT notifyStatus FROM FiringNotificationsStatus WHERE user_id=10').get().notifyStatus,0);
  assert.equal(dest.prepare('SELECT count(*) n FROM NotifiedMessages WHERE user_id=10').get().n,2);
  assert.equal(dest.prepare('SELECT telegram_notify_id FROM DuplicateNotifications WHERE user_id=10').get().telegram_notify_id,100);
  assert.equal(dest.prepare('SELECT count(*) n FROM FiredEmployees').get().n,1);
  dest.close();
  const second=launch();assert.equal(second.status,0,second.stderr+second.stdout);assert.equal(JSON.parse(second.stdout.trim()).users,0);
  assert.deepEqual(fs.readFileSync(from),before);
});
test('legacy import rejects invalid realms atomically and never opens a missing source as a new database',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bridge-legacy-invalid-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const from=path.join(dir,'old.db'),to=path.join(dir,'new.db');
  const src=new SQLite(from);init(src);
  src.prepare('INSERT INTO Users(id) VALUES (1),(2)').run();
  src.prepare("INSERT INTO ZulipCredentials VALUES (1,'one','a@example.org','https://zulip.example.org',1,0),(2,'two','b@example.org','https://not-allowed.example.org',1,0)").run();src.close();
  const importer=require('../helpers/runtime/importLegacy');
  const dest=database(to);user(dest,99);dest.close();
  assert.throws(()=>importer.run(from,to),/LEGACY_REALM_NOT_ALLOWED/);
  const check=database(to);assert.deepEqual(check.prepare('SELECT id FROM Users').all(),[{id:99}]);check.close();
  assert.throws(()=>importer.run(path.join(dir,'missing.db'),to));
  assert.equal(fs.existsSync(path.join(dir,'missing.db')),false);
  assert.throws(()=>importer.run(to,to),/SOURCE_EQUALS_DESTINATION/);
});

test('formatted help supports both languages and safe Telegram HTML',async()=>{
  const html=require('../helpers/runtime/telegramHtml');
  assert.equal(html.renderHelp('# A & B\n**x < y**\n<a>'),'<b>A &amp; B</b>\n<b>x &lt; y</b>\n&lt;a&gt;');
  const db=database(),help=require('../helpers/app/botCommands/help');
  const sent=[];const ctx={chat:{id:123},reply:async(text,options)=>sent.push({text,options})};
  await help(ctx,db);
  db.prepare("INSERT INTO Langs(user_id,lang) VALUES (123,'eng')").run();await help(ctx,db);
  assert.match(sent[0].text,/<b>🔑 01 · Подключение<\/b>/);
  assert.match(sent[1].text,/<b>🔑 01 · Connect your account<\/b>/);
  for(const item of sent){
    assert.equal(item.options.parse_mode,'HTML');
    assert.equal(item.options.link_preview_options.is_disabled,true);
    assert.ok(item.text.length<4096);
    for(const command of ['/register','/unregister','/diagnostics','/diagnosticsnow','/diagnosticsoff','/cancel'])assert.ok(item.text.includes(command));
  }
  db.close();
});
test('diagnostic dashboard escapes values, formats bars and retains all delivery paths',async(t)=>{
  const d=require('../helpers/runtime/diagnostics'),db=database();t.after(()=>db.close());
  user(db,555);
  const s={...d.sample(db),now:Date.parse('2026-11-29T05:00:00Z'),memoryUsed:47*1048576,memoryLimit:512*1048576,heap:18*1048576,heapLimit:387*1048576,rawKey:'',alertKey:'',healthIssues:[]};
  const normal=d.report(s,'rus');
  assert.match(normal,/🟢 <b>Система в норме<\/b>/);
  assert.match(normal,/<code>█░░░░░░░░░<\/code>  <b>9%<\/b>/);
  assert.match(normal,/2026-11-29 05:00 UTC/);
  const warned=d.report({...s,rawKey:'subsystems',healthIssues:['<bad>&state']},'eng','Warning <test>');
  assert.match(warned,/⚠️ <b>Needs attention<\/b>/);
  assert.ok(warned.includes('&lt;bad&gt;&amp;state'));assert.ok(warned.includes('Warning &lt;test&gt;'));
  const sent=[];const ctx={from:{id:555},message:{text:'09:00 Europe/Samara'},reply:async(text,options)=>sent.push({text,options}),persistSession:async()=>{}};
  await require('../helpers/app/botCommands/diagnosticsnow')(ctx,db);
  await require('../dialogBranches/diagnostics')(ctx,db);
  assert.equal(sent[0].options.parse_mode,'HTML');
  assert.equal(sent.at(-1).options.parse_mode,'HTML');
  d.subscribe(db,555,{time:'09:00',zone:'Europe/Samara'},new Date('2026-11-29T04:30:00Z'));
  const reports=[],bot={telegram:{sendMessage:async(id,text,options)=>reports.push({id,text,options})}};
  await d.deliver(db,bot,s);
  await d.deliver(db,bot,{...s,rawKey:'memory',alertKey:'memory'});
  await d.deliver(db,bot,s);
  db.prepare("UPDATE DiagnosticSubscriptions SET last_run_id='previous-run' WHERE user_id=555").run();
  await d.deliver(db,bot,s);
  assert.equal(reports.length,4);
  for(const r of reports){assert.equal(r.options.parse_mode,'HTML');assert.ok(r.text.length<4096);assert.ok(r.text.includes('<code>'));}
  assert.match(reports[0].text,/Ежедневный отчёт/);
  assert.match(reports[1].text,/Предупреждение/);
  assert.match(reports[2].text,/нормализовалось/);
  assert.match(reports[3].text,/перезапустился/);
});
