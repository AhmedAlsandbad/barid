'use strict';
// Starts a throw-away Dovecot IMAP server and an SMTP sink on this machine for tests.
// Nothing here touches a real mailbox.
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { SMTPServer } = require('smtp-server');
const { simpleParser } = require('mailparser');

const freePort = () => new Promise((res, rej) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); });
  s.on('error', rej);
});

const waitPort = async (port, ms = 10000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const ok = await new Promise(r => { const c = net.connect(port, '127.0.0.1', () => { c.end(); r(true); }); c.on('error', () => r(false)); });
    if (ok) return;
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error(`port ${port} did not open`);
};

function dovecotAvailable() {
  try { execFileSync('dovecot', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
}

async function startServers({ user = 'tester@barid.test', pass = 'secret-pass' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'barid-imap-'));
  fs.chmodSync(dir, 0o755);
  const key = path.join(dir, 'key.pem'), cert = path.join(dir, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=localhost'], { stdio: 'ignore' });
  fs.chmodSync(key, 0o644);
  const mail = path.join(dir, 'mail');
  fs.mkdirSync(mail, { mode: 0o777 });
  fs.chmodSync(mail, 0o777);
  const imapPort = await freePort();
  const runDir = path.join(dir, 'run');
  fs.mkdirSync(runDir);
  fs.writeFileSync(path.join(dir, 'users'), `${user}:{PLAIN}${pass}::::::\n`);
  const conf = path.join(dir, 'dovecot.conf');
  fs.writeFileSync(conf, `
base_dir = ${runDir}
state_dir = ${path.join(dir, 'state')}
log_path = ${path.join(dir, 'dovecot.log')}
protocols = imap
listen = 127.0.0.1
ssl = required
ssl_cert = <${cert}
ssl_key = <${key}
auth_mechanisms = plain login
disable_plaintext_auth = no
first_valid_uid = 0
mail_location = maildir:${mail}/%u
mail_plugins =
mailbox_idle_check_interval = 1 secs
passdb {
  driver = passwd-file
  args = ${path.join(dir, 'users')}
}
userdb {
  driver = static
  args = uid=nobody gid=nogroup home=${mail}/%u
}
service imap-login {
  chroot =
  inet_listener imap {
    port = 0
  }
  inet_listener imaps {
    port = ${imapPort}
    ssl = yes
  }
}
service anvil {
  chroot =
}
namespace inbox {
  inbox = yes
  separator = /
  mailbox Sent {
    special_use = \\Sent
    auto = subscribe
  }
  mailbox Archive {
    special_use = \\Archive
    auto = subscribe
  }
  mailbox Trash {
    special_use = \\Trash
    auto = subscribe
  }
  mailbox Junk {
    special_use = \\Junk
    auto = subscribe
  }
  mailbox Drafts {
    special_use = \\Drafts
    auto = subscribe
  }
}
`);
  fs.mkdirSync(path.join(dir, 'state'));
  const proc = spawn('dovecot', ['-F', '-c', conf], { stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  proc.stdout.on('data', d => { log += d; });
  proc.stderr.on('data', d => { log += d; });
  try { await waitPort(imapPort); } catch (e) {
    proc.kill();
    const extra = fs.existsSync(path.join(dir, 'dovecot.log')) ? fs.readFileSync(path.join(dir, 'dovecot.log'), 'utf8') : '';
    throw new Error(`Dovecot did not start: ${log}\n${extra}`);
  }

  // SMTP sink: accepts mail for anyone and keeps it in memory
  const received = [];
  const smtpPort = await freePort();
  const smtp = new SMTPServer({
    secure: true, key: fs.readFileSync(key), cert: fs.readFileSync(cert),
    authOptional: false,
    disableReverseLookup: true,
    onAuth(auth, _s, cb) { if (auth.username === user && auth.password === pass) cb(null, { user }); else cb(new Error('Invalid login')); },
    onData(stream, session, cb) {
      const chunks = [];
      stream.on('data', c => chunks.push(c));
      stream.on('end', async () => {
        const raw = Buffer.concat(chunks);
        received.push({ envelope: session.envelope, raw, parsed: await simpleParser(raw) });
        cb();
      });
    }
  });
  await new Promise(r => smtp.listen(smtpPort, '127.0.0.1', r));

  return {
    user, pass, imapPort, smtpPort, received, dir,
    async stop() {
      await new Promise(r => smtp.close(r));
      proc.kill('SIGTERM');
      await new Promise(r => proc.once('exit', r));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

module.exports = { startServers, dovecotAvailable };
