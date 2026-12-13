# Security

Barid handles people's email and passwords, so security reports are taken seriously.

Please don't describe a security problem in a public issue. If the repository's **Security** tab shows **Report a vulnerability**, use it, with steps to reproduce. Otherwise open an issue that only says you have a security report and asks for a private way to send it. A fix goes out in the next release.

How Barid protects your data:

- It connects straight from your Mac to your mail servers. There is no Barid server.
- Passwords and sign-in tokens are encrypted with the macOS Keychain.
- Email HTML is cleaned with sanitize-html and shown in a sandboxed frame with scripts off; remote pictures are blocked until you allow them.
- The window runs with context isolation and the Chromium sandbox, and can only call an allow list of functions.
