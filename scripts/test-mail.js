import '../lib/config.js';
import { sendMail } from '../lib/mail.js';

const to = String(process.argv[2] || '').trim();
if (!to) { console.log('Usage: node scripts/test-mail.js you@gmail.com'); process.exit(1); }
const e = process.env;
console.log('SMTP_HOST :', e.SMTP_HOST || '(empty - emails will only print here)');
console.log('SMTP_PORT :', e.SMTP_PORT || '587');
console.log('SMTP_USER :', e.SMTP_USER || '(empty)');
console.log('SMTP_PASS :', e.SMTP_PASS ? `(set, ${e.SMTP_PASS.length} characters)` : '(empty)');
try {
  const r = await sendMail({ to, subject: 'RAREVO test email', text: 'If you can read this, your email settings work.' });
  console.log(r.sent ? '\nSUCCESS: email sent. Check your inbox (and Spam).' : '\nSMTP_HOST is empty, so nothing was really sent.');
} catch (err) { console.log('\nFAILED:', err.message); }
process.exit(0);