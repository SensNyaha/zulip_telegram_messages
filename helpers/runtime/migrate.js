const {encrypt,decrypt,key,PREFIX} = require('./crypto');
module.exports = function migrate(db) {
  key();
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS DeliveryReservations (
        user_id INTEGER NOT NULL REFERENCES Users(id) ON DELETE CASCADE,
        zulip_message_id INTEGER NOT NULL, state TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        PRIMARY KEY(user_id,zulip_message_id));
      CREATE TABLE IF NOT EXISTS DuplicateNotifications (
        user_id INTEGER NOT NULL REFERENCES Users(id) ON DELETE CASCADE,
        telegram_notify_id INTEGER NOT NULL, PRIMARY KEY(user_id,telegram_notify_id));
      INSERT OR IGNORE INTO DuplicateNotifications
        SELECT user_id,telegram_notify_id FROM NotifiedMessages n
        WHERE rowid NOT IN (SELECT MIN(rowid) FROM NotifiedMessages GROUP BY user_id,zulip_message_id);
      DELETE FROM NotifiedMessages WHERE rowid NOT IN
        (SELECT MIN(rowid) FROM NotifiedMessages GROUP BY user_id,zulip_message_id);
      CREATE UNIQUE INDEX IF NOT EXISTS notified_user_message ON NotifiedMessages(user_id,zulip_message_id);
      CREATE TABLE IF NOT EXISTS RealmMembers (
        realm TEXT NOT NULL, member_id INTEGER NOT NULL, active INTEGER NOT NULL,
        generation INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(realm,member_id));
      CREATE TABLE IF NOT EXISTS MemberEvents (
        realm TEXT NOT NULL, member_id INTEGER NOT NULL, generation INTEGER NOT NULL,
        user_id INTEGER NOT NULL REFERENCES Users(id) ON DELETE CASCADE,
        fullname TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending',
        PRIMARY KEY(realm,member_id,generation,user_id));
      CREATE TABLE IF NOT EXISTS UnreadSnapshots (
        user_id INTEGER PRIMARY KEY REFERENCES Users(id) ON DELETE CASCADE,
        payload TEXT NOT NULL, expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS BotSessions (
        id TEXT PRIMARY KEY, payload TEXT NOT NULL, expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS AppMeta (name TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
    require('./featureSchema')(db);
    const marker=db.prepare("SELECT value FROM AppMeta WHERE name='key_check'").get();
    if(marker){if(decrypt(marker.value,'key-check')!=='bridge')throw new Error('Invalid master key');}
    else db.prepare("INSERT INTO AppMeta VALUES ('key_check',?)").run(encrypt('bridge','key-check'));
    const rows = db.prepare('SELECT user_id,api_key FROM ZulipCredentials').all();
    const update = db.prepare('UPDATE ZulipCredentials SET api_key=? WHERE user_id=?');
    for (const row of rows) {
      if (row.api_key.startsWith(PREFIX)) decrypt(row.api_key);
      else update.run(encrypt(row.api_key),row.user_id);
    }
    db.prepare("UPDATE DeliveryReservations SET state='uncertain' WHERE state='sending'").run();
    db.prepare("UPDATE MemberEvents SET state='uncertain' WHERE state='sending'").run();
  })();
};
