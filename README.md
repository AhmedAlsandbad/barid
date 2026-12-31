# Barid

[![Build](https://github.com/AhmedAlsandbad/barid/actions/workflows/build.yml/badge.svg)](https://github.com/AhmedAlsandbad/barid/actions/workflows/build.yml) [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Barid (Arabic for “mail”) is a free, open-source email app for the Mac.

All your email accounts in one good-looking Mac app: one inbox for everything, 11 colour themes with light and dark mode, your own accent colour, sidebar background and font, three layouts, fast sync that reconnects after sleep, mail rules, trackpad swipes, a menu bar icon, WhatsApp, Telegram and Teams beside your mail, your calendar in a side panel, send later, undo send, templates, one-click unsubscribe, meeting invites you can answer, attachment preview, snooze, search with operators (`from:`, `has:attachment`, `is:unread`…), autosaved drafts, send-as aliases, folder management and keyboard shortcuts. Barid loads your **whole mailbox**, not just the newest messages: the latest mail appears instantly and the rest walks in behind it. Barid updates itself.

![Barid inbox](docs/inbox.png)

## Install on your Mac

1. Open the latest release on this repository's **Releases** page and download `Barid-…-mac.dmg` (or the `.zip`).
2. Open the `.dmg` and drag **Barid** into **Applications**.
3. The first time only: in **Applications**, right-click **Barid** and choose **Open**, then **Open** again.
   If macOS still blocks it, open **System Settings › Privacy & Security**, scroll down and click **Open Anyway** next to Barid.

Barid isn't signed with a paid Apple developer certificate, which is why macOS asks once. It works on Apple Silicon and Intel Macs.

**Updates:** from version 0.2 on, Barid checks this repository for a new build, downloads it in the background and shows **Restart to update**. Builds before 0.2 can't update themselves, so install 0.2 once by hand the same way. You can turn automatic updates off in **Settings › About**.

## Add your accounts

Click a provider on the welcome screen, or **Add account** in the sidebar later.

| Account | What you need |
| --- | --- |
| Gmail / Google Workspace | An **app password**: turn on 2-Step Verification, then make one at <https://myaccount.google.com/apppasswords> and paste the 16 letters into Barid. |
| iCloud Mail | An app-specific password from <https://account.apple.com> › Sign-In and Security › App-Specific Passwords. |
| Yahoo | An app password from Yahoo Account Security › Generate app password. |
| Zoho, your own domain, most hosts | Your normal email password. Barid fills in the server names; open **Server settings** if your host uses different ones. |
| Outlook.com, Hotmail, Microsoft 365 | **Sign in with Microsoft** in your browser. Work accounts may need your IT admin to allow Barid. |
| Google Workspace / Microsoft 365 on your own domain | Barid recognises the domain from its MX records and offers the right sign-in button. |

Tip: mail you forward from another address into Gmail shows up in Barid through your Gmail account, so you don't need to add the other address.

### Sign in with Microsoft (Outlook, Hotmail, Microsoft 365)

Click **Sign in with Microsoft** when adding the account; your browser opens, you sign in there, and Barid comes back to the front by itself, signed in. It stays signed in: Barid renews the sign-in quietly in the background — no passwords typed into Barid, and no app registration of your own once Barid's built-in app ID is in the build (`BUILTIN_CLIENTS` in `src/main/oauth.js`).

Barid's Microsoft app ID is built in, so **Sign in with Microsoft** opens your browser like Mailbird with nothing to paste. To use your own registration instead, paste its Application (client) ID in **Settings › Sign-in apps**.

### Sign in with Google (optional)

Barid's Google client ID is built in. The Google project is **In production** (not verified by Google), so sign-in stays and doesn't end after 7 days; Google shows "Google hasn't verified this app" the first time, so choose **Advanced › Go to Barid**. Unverified apps are limited to 100 Google accounts. Paste the client secret from the Google Cloud console into **Settings › Sign-in apps** once — it is deliberately not in this public repo — and **Sign in with Google** opens your browser like Mailbird. App passwords also still work.

## Using Barid

- **All inboxes** shows every account together, and Drafts, Archive and Trash are unified across accounts too. Trash can be emptied for good, and deleting inside Trash is permanent.
- **Apps beside your mail**: WhatsApp, Telegram, Teams, Trello, Asana, Todoist, Google Drive, Dropbox, Notion, Evernote and Feedly in the sidebar — plus **your own custom app**: any website (your CRM, a dashboard) from Settings › Apps. Each app signs in separately and cannot see your email.
- **Snippets**: a whole email — recipients, subject, text — saved in Settings › Writing and sent in one click from the sidebar.
- **Signature logo**: add your company logo or photo under your signature per account.
- **Move mail anywhere**: drag conversations onto a folder, or use Move to reach folders in your other accounts. Right-click a folder to favourite it or give it a colour; favourites sit at the top of the sidebar.
- **Attachment preview**: click a PDF, picture or text file and it opens right inside Barid. Use the arrow keys to go through the files, Space or Esc to close.
- **Meeting invites** show as a card with the date, place and who's invited. Answer **Yes**, **Maybe** or **No** and the organizer's calendar is updated; **Add to calendar** opens the invite in your calendar app.
- **Newest on top**: in a conversation the latest message comes first, with the reply box above it. Turn it off in Settings › Appearance.
- **Double-click** an email to open it in a window of its own.
- **Saved searches**: after a search, press **Save search** and it stays in the sidebar, one click away. Right-click it to rename or remove it.
- **Open tracking** (optional, your own server): tick **Track opens** while writing and Barid notifies you when the client opens your email, with open counts in Settings › Reading. Needs the tiny free Cloudflare Worker in [`tracking-worker/`](tracking-worker/README.md) deployed on your own domain — no third party sees your mail. Apple Mail preloads images, so Apple opens are a signal, not proof.
- **Block and mute**: block a sender from a message's More menu (their mail goes to Junk) or mute a conversation. When writing, pick **Remind me if no reply** and Barid nudges you if nobody answers in time.
- **Drafts live on the server** too: closing the writing window saves into your Drafts folder, and **Edit draft** in the Drafts box picks it up again — on any device.
- **Print, Save as PDF, Export .eml**, message headers, and **Save all attachments** from the More menu. Opened mail is cached on your Mac, so it still opens offline.
- **Your accounts, your order**: reorder accounts, pick a default for new mail, mute notifications per account, set quiet hours, and export/import a settings backup (no passwords) from Settings › About.
- **All inboxes** shows every account together; the coloured bar on each message tells you which account it came to. Use the chips above the list to see one account.
- **Snooze** (clock button or `B`) hides a conversation until the time you pick, then brings it back unread with a notification.
- Pictures from the internet are blocked until you click **Show pictures** (senders can't track when you open their mail). **Always from this sender** remembers your choice.
- **Settings › Notifications** can make Barid your default mail app for email links.
- **Themes and layouts** (Settings › Appearance): pick one of 11 themes, light or dark, the reading pane on the right, below or full width, text size, density and how many preview lines show.
- **Send later**: click the arrow beside **Send** and pick a time. Scheduled mail waits under **Scheduled**, where you can send it now, edit it or cancel it. Barid must be open at that time to send it.
- **Undo send**: after you press Send you get a few seconds to take it back (set 0 to 30 seconds in Settings › Writing).
- **Templates**: save replies you type often in Settings › Writing, then insert them with the template button while writing.
- **Unsubscribe**: newsletters show an **Unsubscribe** button that unsubscribes in one click when the sender supports it.
- **Folders in a click**: **New folder** in the sidebar makes a folder on your mail server, and **Move to › New folder** makes one and files the email in it.
- **Attachments** lists every message with a file, across all accounts.
- **All your mail**: the newest 200 messages appear instantly, then Barid keeps loading older mail in the background until the whole folder is in — scroll and it is all there. It only downloads what changed since last time and reads the top messages ahead, so opening them is instant.
- **Drafts save themselves**: close the writing window and your draft is waiting next time you write. Sending while offline queues the message and Barid retries until it goes out. After your Mac wakes or the network changes it reconnects by itself, and a banner tells you when you're offline.
- **Your look** (Settings › Appearance): pick any accent colour, a sidebar background (or your own picture), a font, and the frosted glass sidebar.
- **Rules** (Settings › Rules): move, archive, star, mark read or delete new mail by sender, recipient or subject. **Run now** applies a rule to mail that's already in the inbox.
- **Trackpad swipes**: swipe a message left or right with two fingers. Choose what each direction does in Settings › Reading (archive and mark read by default).
- **Menu bar**: the envelope in the menu bar shows your unread count, your latest unread mail, and New Message / Check Mail Now.
- **Apps**: WhatsApp, Telegram and Teams open in the sidebar under **Apps**, each signed in separately and kept on your Mac. The calendar button above the list opens Google or Outlook calendar beside your mail. Some sign-ins (Google's especially) may refuse embedded windows; use **Open in your browser** then.
- **Tour**: a short tour shows the main parts the first time; replay it from Settings › About.

![Your look](docs/your-look.png)
![Rules](docs/rules.png)
![Calendar beside mail](docs/calendar.png)
![Themes](docs/themes.png)
![Send later](docs/send-later.png)

### Keyboard shortcuts

| Key | Action | Key | Action |
| --- | --- | --- | --- |
| `C` | New message | `E` | Archive |
| `R` | Reply | `#` | Delete |
| `A` | Reply all | `!` | Junk |
| `F` | Forward | `S` | Star |
| `J` / `K` | Next / previous | `U` | Read / unread |
| `/` | Search | `B` | Snooze |
| `⌘ ↩` | Send | `V` | Move to folder |
| `⌘ 1…5` | Inbox, Unread, Starred, Snoozed, Sent | `?` | All shortcuts |

## Privacy

Barid connects straight from your Mac to your mail servers (IMAP and SMTP). There is no Barid server. Passwords and sign-in tokens are encrypted with your macOS Keychain; mail is cached in `~/Library/Application Support/Barid`. Removing an account in Barid never deletes mail from the server.

## For developers

```bash
npm install
npm run demo        # the app with made-up mail, no accounts needed
npm start           # the real app
npm test            # unit tests
npm run test:imap   # engine tests against a local Dovecot practice server (needs dovecot, run as root)
npm run test:ui     # drives the real window against that practice server (also needs xvfb on Linux)
npm run dist:mac    # build dist/mac-universal/Barid.app (on a Mac)
```

Built with Electron, [ImapFlow](https://github.com/postalsys/imapflow), [Nodemailer](https://nodemailer.com) and mailparser. Email HTML is cleaned with sanitize-html and shown in a sandboxed frame with scripts off.

Every push to `main` runs all the tests (unit, practice mail server, the real app), builds a universal Mac app, checks that it opens, and only then publishes it on the Releases page. Pull requests run the unit tests, the practice mail server tests, a UI smoke run and a Mac build.

## Contributing

Bug reports, ideas and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for how to report a bug, run the tests and send a change, and [SECURITY.md](SECURITY.md) for security reports.

## License

Barid is released under the [MIT License](LICENSE).
