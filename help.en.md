# 📘 ZULIP ↔ TELEGRAM
Your messages and notifications in one chat.

## 🔑 01 · Connect your account
/register — Register

1. In Zulip, open Personal settings → Account & privacy → Manage API key.
2. Send your API key to the bot.
3. Enter your email and the HTTPS address of an allowed Zulip server (e.g. https://zulip.example.org).
4. Wait for confirmation.

**Bot restarted?** Select Register to resume the saved step.

/testrequest — Check connection
/changeapikey — Change API key
/unregister — Remove registration and its data

## 💬 02 · Messages & replies
Each notification offers:
**Mark as read** — mark the Zulip message read.
**Reply: OK** — send a quick reply.
**React: 👍** — add a reaction.
**Reply** — write your own text.

For a custom reply, select Reply and reply directly to the prompt or original notification within 15 minutes. After confirmed delivery, the bot marks the message read and removes related Telegram messages where the API permits.

## 🔔 03 · Notifications
/freeze — Pause notifications
/unfreeze — Resume notifications
/changetimeout — Notification delay in seconds (default: 300)
/changefires — Account deactivation alerts: on/off

## 📊 04 · Diagnostics
/diagnosticsnow — Current status
/diagnostics — Subscribe to reports and warnings
/diagnosticsoff — Disable diagnostics

Enter a report time, e.g. **09:00 Europe/Samara**. The server default timezone is used if omitted. Warnings are automatic.

## ⚙️ 05 · Controls
/menu — Main menu
/switchlang — Russian / English
/cancel — Cancel the current dialog
/help — Open this guide

Send a command or use the buttons in the main menu.
