# TG Drive

A personal netdisk running on a Cloudflare Worker, using Telegram as the
storage backend. Files are split into 19 MB chunks and stored as documents
sent by your own Telegram bot; the file index lives in Cloudflare KV.

## Features

- Web GUI: upload (click or drag & drop), download, delete, search
- Automatic chunking for large files; downloads stream the chunks back together
- Password-protected (cookie session)
- First-run setup page: paste a BotFather token, send `/start` to the bot, done

## Deploy

1. Create a KV namespace and bind it as `DRIVE_KV`.
2. Set a `PASSWORD` secret on the Worker.
3. Deploy `worker.js` and attach a custom domain.
4. Open the site, log in, and follow the setup instructions to bind a
   Telegram bot created via [@BotFather](https://t.me/BotFather).

Alternatively set `TG_TOKEN` and `TG_CHAT_ID` bindings to skip the setup page.

## Notes

- Telegram's Bot API limits downloads to 20 MB per file, hence the 19 MB chunks.
- Bot chats are not end-to-end encrypted; do not store sensitive documents.
- For personal use only. Respect Telegram's Terms of Service.
