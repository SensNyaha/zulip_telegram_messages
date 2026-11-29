Bot controls

Register (/register)
1. In Zulip, open Personal settings → Account & privacy → Manage API key. Copy your key and send it to the bot.
2. Enter your Zulip account email.
3. Enter the HTTPS address of an allowed Zulip server, for example https://zulip.example.org.
4. The bot verifies your credentials and completes registration. If it restarts, select Register to resume the saved step.

Remove registration (/unregister) — remove your registration and its data.
Check connection (/testrequest) — verify Zulip access and account status.
Change API key (/changeapikey) — verify and replace your key.
Pause notifications (/freeze) — temporarily disable notifications.
Resume notifications (/unfreeze) — enable notifications again.
Notification delay (/changetimeout) — set the unread notification delay in seconds (default: 300).
Language / Язык (/switchlang) — switch between Russian and English.
Deactivation alerts: on/off (/changefires) — toggle alerts about account deactivation.
Cancel (/cancel) — end the current dialog.
Main menu (/menu) — display the controls.

Notification buttons: mark as read, quick reply and reactions.

Diagnostics (/diagnostics) — subscribe to daily reports and warnings. Enter a time, e.g. 09:00 Europe/Samara.
Current status (/diagnosticsnow) — receive the current report.
Disable diagnostics (/diagnosticsoff) — unsubscribe.

Reply — type a custom response to a specific notification. After successful submission, the bot marks the Zulip message read and deletes the reply and notification in Telegram where possible. /cancel abandons the draft.
