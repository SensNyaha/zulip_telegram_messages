const crypto = require('node:crypto');
const PREFIX = 'enc:v1:';
function key() {
  const value = require('./secrets').read('CREDENTIALS_MASTER_KEY');
  if (!/^[a-f0-9]{64}$/i.test(value)) throw new Error('CREDENTIALS_MASTER_KEY must be 64 hex characters');
  return Buffer.from(value, 'hex');
}
function scopedKey(scope) {
  return scope ? Buffer.from(crypto.hkdfSync('sha256',key(),Buffer.from('zulip-bridge-v1'),Buffer.from(scope),32)) : key();
}
function encrypt(value,scope='') {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', scopedKey(scope), iv);
  if(scope) c.setAAD(Buffer.from(scope));
  const data = Buffer.concat([c.update(String(value), 'utf8'), c.final()]);
  return PREFIX + Buffer.concat([iv, c.getAuthTag(), data]).toString('base64');
}
function decrypt(value,scope='') {
  if (typeof value !== 'string' || !value.startsWith(PREFIX)) throw new Error('Unencrypted data');
  const data = Buffer.from(value.slice(PREFIX.length), 'base64');
  if(data.length<28) throw new Error('Invalid ciphertext');
  const d = crypto.createDecipheriv('aes-256-gcm', scopedKey(scope), data.subarray(0,12));
  if(scope) d.setAAD(Buffer.from(scope));
  d.setAuthTag(data.subarray(12,28));
  return Buffer.concat([d.update(data.subarray(28)), d.final()]).toString('utf8');
}
module.exports = {encrypt, decrypt, key, PREFIX};
