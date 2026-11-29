// The menu, text-button routing and Telegram command descriptions share one catalog.
const commands={
  start:         {rus:'Начать работу',           eng:'Get started'},
  menu:          {rus:'Главное меню',            eng:'Main menu'},
  help:          {rus:'Помощь',                  eng:'Help'},
  register:      {rus:'Регистрация',             eng:'Register'},
  unregister:    {rus:'Удалить регистрацию',     eng:'Remove registration'},
  testrequest:   {rus:'Проверить связь',         eng:'Check connection'},
  changeapikey:  {rus:'Сменить API-ключ',        eng:'Change API key'},
  freeze:        {rus:'Пауза уведомлений',       eng:'Pause notifications'},
  unfreeze:      {rus:'Возобновить уведомления', eng:'Resume notifications'},
  changetimeout: {rus:'Задержка уведомлений',    eng:'Notification delay'},
  switchlang:    {rus:'Язык / Language',         eng:'Language / Язык'},
  changefires:   {rus:'Деактивации: вкл/выкл',   eng:'Deactivation alerts: on/off'},
  diagnostics:   {rus:'Диагностика',             eng:'Diagnostics'},
  diagnosticsnow:{rus:'Состояние сейчас',        eng:'Current status'},
  diagnosticsoff:{rus:'Отключить диагностику',   eng:'Disable diagnostics'},
  cancel:        {rus:'Отмена',                  eng:'Cancel'}
};
const rows=[
  ['help'],
  ['register','unregister'],
  ['testrequest','changeapikey'],
  ['freeze','unfreeze'],
  ['changetimeout','switchlang'],
  ['changefires','cancel'],
  ['diagnostics','diagnosticsnow'],
  ['diagnosticsoff']
];
const language=lang=>lang==='eng'?'eng':'rus';
const keyboard=lang=>rows.map(row=>row.map(name=>commands[name][language(lang)]));
const descriptions=lang=>Object.entries(commands).map(([command,labels])=>({command,description:labels[language(lang)]}));
function bindCommands(bot,resolveHandler){
  for(const [name,labels] of Object.entries(commands)){
    const handler=resolveHandler(name);
    bot.command(name,handler);
    bot.hears([...new Set(Object.values(labels))],handler);
  }
}
module.exports={commands,keyboard,descriptions,bindCommands};
