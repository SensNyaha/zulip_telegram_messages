const {encrypt,decrypt}=require('./crypto');
const raw=process.env.SESSION_TTL_SEC ?? '0';
const ttl=Number(raw);
if(!Number.isSafeInteger(ttl)||ttl<0||ttl>315360000)throw new Error('Invalid SESSION_TTL_SEC');
function sqliteStore(db){
  return {
    async get(id){const row=db.prepare('SELECT payload FROM BotSessions WHERE id=? AND (expires_at=0 OR expires_at>unixepoch())').get(id);return row?JSON.parse(decrypt(row.payload,'session:'+id)):undefined;},
    async set(id,value){db.prepare('INSERT INTO BotSessions(id,payload,expires_at) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,expires_at=excluded.expires_at').run(id,encrypt(JSON.stringify(value),'session:'+id),ttl?Math.floor(Date.now()/1000)+ttl:0);},
    async delete(id){db.prepare('DELETE FROM BotSessions WHERE id=?').run(id);}
  };
}
module.exports={sqliteStore};
