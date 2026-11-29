const {request} = require('./api');
module.exports = async credentials => {
  try { await request(credentials,'messages',{anchor:'newest',num_before:0,num_after:0}); return true; }
  catch { return false; }
};
