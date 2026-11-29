module.exports = (level, event, fields = {}) => {
  // Never pass raw HTTP errors, credentials, URLs or message contents.
  console.log(JSON.stringify({time:new Date().toISOString(),level,event,...fields}));
};
