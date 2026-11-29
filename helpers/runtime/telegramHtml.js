// Render only the Telegram HTML subset we actually use.
const escape=value=>String(value??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const bold=value=>'<b>'+escape(value)+'</b>';
const italic=value=>'<i>'+escape(value)+'</i>';
const code=value=>'<code>'+escape(value)+'</code>';
const options=Object.freeze({parse_mode:'HTML',link_preview_options:{is_disabled:true}});
// Small, deliberately restricted renderer for the bundled help files.
// Raw HTML, links and arbitrary Markdown are never interpreted.
function renderHelp(source){
  return String(source).trim().split(/\r?\n/).map(line=>{
    const heading=/^#{1,3}\s+(.+)$/.exec(line);
    if(heading)return bold(heading[1]);
    return line.split(/(\*\*[^*\n]+\*\*)/g).map(part=>part.startsWith('**')&&part.endsWith('**')&&part.length>4?bold(part.slice(2,-2)):escape(part)).join('');
  }).join('\n');
}
module.exports={escape,bold,italic,code,options,renderHelp};
