const {encrypt} = require('../../runtime/crypto');
const {normalizeRealm} = require('../../zulip/api');
module.exports = (db,userId,{apiKey,username,realm},verified) =>
  db.prepare('INSERT OR IGNORE INTO ZulipCredentials(user_id,api_key,username,realm,verified) VALUES (?,?,?,?,?)')
    .run(userId,encrypt(apiKey),username,normalizeRealm(realm),+verified).changes > 0;
