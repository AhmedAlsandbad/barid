# Contributing to Barid

Thanks for helping. Bug reports, ideas and pull requests are all welcome.

## Reporting a bug

Open an issue with:

- your Barid version (**Settings › About**) and macOS version
- which kind of account it happens with (Gmail, iCloud, Outlook, your own domain…)
- what you did, what you expected and what happened
- if Barid shows a problem screen or the window stays empty, the log from **Help › Show Barid’s Log** (remove anything private first)

Please never paste passwords, app passwords or sign-in tokens into an issue.

## Working on the code

```bash
npm install
npm run demo        # the app with made-up mail, no accounts needed
npm test            # unit tests, run them before every pull request
npm run test:imap   # engine tests against a local Dovecot server (Linux, needs dovecot and root)
npm run test:ui     # drives the real window against that practice server (Linux, needs xvfb too)
```

- Keep pull requests small and about one thing, and say in the description what a user would notice before and after.
- Add or update a test for anything in `src/main` that changes how mail is fetched, moved or deleted.
- Barid must never delete, move or send mail the person didn't ask for. Changes to rules, sync or sending get the closest review.
- The renderer runs sandboxed with no Node access; talk to the main process only through `window.barid` in `src/preload.js`, and add new calls to the allow list in `src/main/main.js`.
- Every pull request runs the unit tests, the practice mail server tests, a UI smoke run and a Mac build.

## Project layout

| Folder | What's in it |
| --- | --- |
| `src/main` | Electron main process: accounts, IMAP/SMTP engine, rules, updater, sign-in |
| `src/renderer` | The window: inbox, reader, compose, settings, themes |
| `test/unit`, `test/integration` | Unit tests and tests against a real IMAP server |
| `scripts` | Screenshot and UI smoke run |
| `tracking-worker` | Optional Cloudflare Worker for read receipts you host yourself |

By contributing, you agree that your contribution is licensed under the MIT License in [LICENSE](LICENSE).
