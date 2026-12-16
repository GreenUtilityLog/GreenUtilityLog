# Scheduled social posts

Posts to **Telegram**, **Discord** and **X** at a set time, from `social/posts.json`.
The workflow `.github/workflows/social.yml` runs every 15 minutes and sends what is due.

## A post

```json
{
  "id": "vote-round-52",
  "at": "2026-12-21T09:30:00+01:00",
  "channels": ["telegram", "discord", "x"],
  "text": "A new voting round is open 🗳️ …",
  "x": "Shorter text for X (280 at most) …",
  "image": "docs/share/vote.png",
  "approved": false
}
```

- `id`: lower-case letters, digits and `-`, unique.
- `at`: the time, with its offset (`+01:00` in winter in the Netherlands).
- `x`: optional; X gets `text` otherwise. X counts a link as 23 and an emoji as 2.
- `image`: optional, a file in `docs/share/`. It goes to Telegram and Discord; X gets text only for now.
- `approved`: nothing goes out until the owner approves it (`true`).

A post goes out at most 6 hours after its time; one missed for longer is left alone.
`node social/post.mjs --check` checks the queue (CI runs it), `node --test social/test.mjs` the code.

## Keys (repository secrets, never in the repository)

GitHub → Settings → Secrets and variables → Actions → New repository secret.

| Secret | Where it comes from |
|---|---|
| `TELEGRAM_BOT_TOKEN` | @BotFather → `/newbot`. Add the bot to the group as admin. |
| `TELEGRAM_CHAT_ID` | Run the workflow once with only the token set: it lists the chats the bot has seen, with their id. |
| `DISCORD_WEBHOOK_URL` | Channel settings → Integrations → Webhooks → New Webhook → Copy URL (needs "Manage Webhooks" in that server). |
| `X_API_KEY`, `X_API_SECRET` | developer.x.com → your app → Keys and tokens → API Key and Secret. |
| `X_ACCESS_TOKEN`, `X_ACCESS_SECRET` | Same page, after setting the app's permissions to **Read and write**: Access Token and Secret. |

A channel without its keys is skipped. A channel that fails shows as a warning on the run and is tried again on the next one.
