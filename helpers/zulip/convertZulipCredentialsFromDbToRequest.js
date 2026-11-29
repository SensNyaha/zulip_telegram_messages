const {decrypt} = require('../runtime/crypto');
module.exports = ({api_key,username,realm}) => ({apiKey:decrypt(api_key),username,realm});
