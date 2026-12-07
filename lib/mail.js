/* Minimal SMTP sender (no packages). Configure SMTP_* in .env.
   Without SMTP settings the message is printed in the server console instead (development mode). */
import net from 'node:net';
import tls from 'node:tls';

export const enabled = () => !!process.env.SMTP_HOST;

export function sendMail({ to, subject, text }) {
  if (!enabled()) {
    console.log('\n--- EMAIL (SMTP not configured, printed here instead) ---\nTo: ' + to + '\nSubject: ' + subject + '\n\n' + text + '\n---------------------------------------------------------\n');
    return Promise.resolve({ console: true });
  }
  const host = process.env.SMTP_HOST, port = Number(process.env.SMTP_PORT) || 587;
  const secure = String(process.env.SMTP_SECURE || (port === 465)).toLowerCase() === 'true';
  const user = process.env.SMTP_USER, pass = process.env.SMTP_PASS;
  const from = process.env.SMTP_FROM || user || 'RAREVO <no-reply@rarevo.in>';
  const fromAddr = (from.match(/<([^>]+)>/) || [null, from])[1];

  return new Promise((resolve, reject) => {
    let sock = secure ? tls.connect(port, host, { servername: host }) : net.connect(port, host);
    let buf = '', waiter = null, done = false, tlsUpgraded = secure;
    const fail = e => { if (!done) { done = true; try { sock.destroy(); } catch (x) {} reject(e); } };
    sock.setTimeout(20000, () => fail(new Error('SMTP timeout')));
    sock.on('error', fail);
    const attach = () => sock.on('data', d => {
      buf += d.toString();
      const lines = buf.split('\r\n');
      // a reply is complete when its last line is "NNN text" (no dash after the code)
      const last = lines.filter(Boolean).pop();
      if (last && /^\d{3} /.test(last) && buf.endsWith('\r\n')) { const r = buf; buf = ''; if (waiter) { const w = waiter; waiter = null; w(r); } }
    });
    attach();
    const reply = () => new Promise(r => { waiter = r; });
    const cmd = async (c, ok) => {
      if (c) sock.write(c + '\r\n');
      const r = await reply();
      if (!r.startsWith(String(ok))) throw new Error('SMTP error: ' + r.trim().split('\r\n').pop());
      return r;
    };
    (async () => {
      await cmd(null, 220);
      let ehlo = await cmd('EHLO rarevo.local', 250);
      if (!tlsUpgraded && /STARTTLS/i.test(ehlo)) {
        await cmd('STARTTLS', 220);
        sock.removeAllListeners('data');
        sock = tls.connect({ socket: sock, servername: host });
        sock.on('error', fail); buf = ''; attach(); tlsUpgraded = true;
        ehlo = await cmd('EHLO rarevo.local', 250);
      }
      if (user) {
        await cmd('AUTH LOGIN', 334);
        await cmd(Buffer.from(user).toString('base64'), 334);
        await cmd(Buffer.from(pass || '').toString('base64'), 235);
      }
      await cmd('MAIL FROM:<' + fromAddr + '>', 250);
      await cmd('RCPT TO:<' + to + '>', 250);
      await cmd('DATA', 354);
      const body = ['From: ' + from, 'To: ' + to, 'Subject: ' + subject, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', '', text.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..')].join('\r\n');
      await cmd(body + '\r\n.', 250);
      sock.write('QUIT\r\n'); done = true; sock.end(); resolve({ sent: true });
    })().catch(fail);
  });
}
