const {encrypt} = require('../../runtime/crypto');
module.exports = (db,userId,newApiKey) => db.prepare('UPDATE ZulipCredentials SET api_key=?, verified=1, failed_attempts=0 WHERE user_id=?').run(encrypt(newApiKey),userId).changes>0;
