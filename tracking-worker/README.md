# Barid open tracking

A tiny Cloudflare Worker that records when a tracked email is opened.
Free tier is plenty (100k requests/day).

## Deploy (5 minutes, once)

1. Make a free account at https://dash.cloudflare.com
2. In this folder:
   ```
   npx wrangler login
   npx wrangler kv namespace create TRACKING
   ```
   Paste the namespace id it prints into `wrangler.toml`.
3. Set your secret key (invent a long random string):
   ```
   npx wrangler secret put TRACKING_KEY
   ```
4. Deploy:
   ```
   npx wrangler deploy
   ```
   You get a URL like `https://barid-tracking.<you>.workers.dev`.
   Optionally attach your own subdomain (Workers > Settings > Domains & Routes),
   e.g. `track.yourdomain.com` — a branded domain looks less suspicious to
   spam filters than a workers.dev address.
5. In Barid: Settings > Reading > Open tracking — paste the URL and the
   same key, then press **Test connection**.
6. When writing, tick **Track opens** before sending. Barid notifies you
   when the message is opened and lists opens in Settings > Reading.

## Honest limits

- Apple Mail Privacy Protection preloads images, so Apple opens can be
  recorded even if nobody read the mail.
- Gmail proxies images, so location/device are unreliable; timing and
  count are the useful signal.
- Opens are kept for 180 days, then expire from KV.
