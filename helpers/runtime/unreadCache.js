const {encrypt,decrypt}=require('./crypto');
const scope=id=>'unread:'+id;
function save(db,id,messages) {
  db.prepare('INSERT INTO UnreadSnapshots(user_id,payload,expires_at) VALUES (?,?,unixepoch()+600) ON CONFLICT(user_id) DO UPDATE SET payload=excluded.payload,expires_at=excluded.expires_at').run(id,encrypt(JSON.stringify(messages),scope(id)));
}
function read(db,id) {
  const row=db.prepare('SELECT payload FROM UnreadSnapshots WHERE user_id=? AND expires_at>unixepoch()').get(id);
  return row?JSON.parse(decrypt(row.payload,scope(id))):[];
}
const clear=(db,id)=>db.prepare('DELETE FROM UnreadSnapshots WHERE user_id=?').run(id);
const purge=db=>db.prepare('DELETE FROM UnreadSnapshots WHERE expires_at<=unixepoch() OR user_id IN (SELECT id FROM Users WHERE isFrozen<>0)').run();
module.exports={save,read,clear,purge};
