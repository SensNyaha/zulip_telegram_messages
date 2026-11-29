const fs=require('node:fs');
function read(name){
  const direct=process.env[name],file=process.env[name+'_FILE'];
  if(file&&direct)throw new Error('Configure only one source for '+name);
  if(!file)return direct||'';
  const st=fs.statSync(file);if(!st.isFile()||st.size>4096)throw new Error('Invalid secret file for '+name);
  return fs.readFileSync(file,'utf8').trim();
}
module.exports={read};
