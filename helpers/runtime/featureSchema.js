module.exports=db=>{
  db.exec(`
    CREATE TABLE IF NOT EXISTS DiagnosticSubscriptions (
      user_id INTEGER PRIMARY KEY REFERENCES Users(id) ON DELETE CASCADE,
      report_time TEXT NOT NULL, timezone TEXT NOT NULL,
      last_day TEXT NOT NULL DEFAULT '', alert_key TEXT NOT NULL DEFAULT '',
      alert_at INTEGER NOT NULL DEFAULT 0, last_run_id TEXT NOT NULL DEFAULT '');
    CREATE TABLE IF NOT EXISTS ReplyJobs (
      user_id INTEGER NOT NULL REFERENCES Users(id) ON DELETE CASCADE,
      input_id INTEGER NOT NULL, zulip_id INTEGER NOT NULL, notification_id INTEGER NOT NULL,
      prompt_id INTEGER, account_tag TEXT NOT NULL, payload TEXT NOT NULL,
      state TEXT NOT NULL, sent_id INTEGER, attempts INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT (unixepoch()), PRIMARY KEY(user_id,input_id));
    CREATE TABLE IF NOT EXISTS TelegramCleanup (user_id INTEGER NOT NULL,message_id INTEGER NOT NULL,created_at INTEGER NOT NULL DEFAULT (unixepoch()),next_at INTEGER NOT NULL DEFAULT 0,attempts INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(user_id,message_id));
    CREATE TABLE IF NOT EXISTS UnreadCursor (user_id INTEGER PRIMARY KEY REFERENCES Users(id) ON DELETE CASCADE,anchor INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS DiagnosticSamples (
      sample_at INTEGER PRIMARY KEY,rss INTEGER NOT NULL,heap INTEGER NOT NULL,run_id TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS reply_jobs_state ON ReplyJobs(state,updated_at);
  `);
  if(!db.pragma('table_info(ReplyJobs)').some(c=>c.name==='attempts'))db.exec('ALTER TABLE ReplyJobs ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0');
  for(const [table,column] of [['DeliveryReservations','checked_at'],['MemberEvents','created_at']])if(!db.pragma('table_info('+table+')').some(c=>c.name===column)){
    db.exec('ALTER TABLE '+table+' ADD COLUMN '+column+' INTEGER NOT NULL DEFAULT 0');
    db.exec('UPDATE '+table+' SET '+column+'=unixepoch()');
  }
  db.prepare("UPDATE ReplyJobs SET state='uncertain' WHERE state='sending'").run();
};
