import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commandOf, internalAddress, isAutomatic, senderVerified, serversFor, splitMail, toEmail, withRest, isAddress } from './email.ts';
import { simpleParser } from 'mailparser';

const headers = (h: Record<string, string>) => ({ headers: new Map(Object.entries(h)) }) as never;

test('a sender counts only when the provider confirmed the From domain', () => {
  const from = 'ada@example.com';
  const G = ['google.com'];
  assert.equal(senderVerified(['mx.google.com; dkim=pass header.i=@example.com header.s=s1; spf=pass smtp.mailfrom=ada@example.com; dmarc=pass (p=NONE) header.from=example.com'], from, G), true);
  assert.equal(senderVerified(['mx.google.com; dkim=pass header.d=example.com'], from, G), true);
  assert.equal(senderVerified(['mx.google.com; spf=pass smtp.mailfrom=bounce@mail.example.com'], from, G), true, 'a subdomain of the From domain');
  assert.equal(senderVerified(['mx.google.com; dkim=pass header.d=evil.test; spf=pass smtp.mailfrom=x@evil.test; dmarc=fail header.from=example.com'], from, G), false, 'signed, but by another domain');
  assert.equal(senderVerified(['mx.google.com; dkim=none; spf=softfail smtp.mailfrom=example.com; dmarc=fail header.from=example.com'], from, G), false);
  assert.equal(senderVerified(['mx.google.com; dmarc=pass header.from=evil.test'], from, G), false);
  assert.equal(senderVerified([], from, G), false, 'no header: not confirmed');
  assert.equal(senderVerified(['mx.google.com; dkim=pass header.d=notexample.com'], from, G), false, 'a domain that only ends the same');
  assert.equal(senderVerified(['mx.evil.test; dmarc=pass header.from=example.com'], from, G), false, 'a header the provider did not add');
  assert.equal(senderVerified(['mx.evil.test; dmarc=pass header.from=example.com', 'mx.google.com; dmarc=fail header.from=example.com'], from, G), false, 'a forged header on top');
  assert.equal(senderVerified(['mx.evil.test; dmarc=pass header.from=example.com', 'mx.google.com; dmarc=pass header.from=example.com'], from, G), true, 'the provider\'s own header further down');
  assert.equal(senderVerified(['mx.google.com; spf=fail (example.com: smtp.mailfrom=ada@example.com) smtp.mailfrom=evil.test; dkim=pass (smtp.mailfrom=example.com) header.d=evil.test'], from, G), false, 'text in comments does not count');
  assert.equal(senderVerified(['mx.google.com; dkim=pass header.d=evil.test; dmarc=pass header.from=evil.test; spf=none header.from=example.com'], from, G), false, 'a property of another clause does not count');
  assert.equal(senderVerified(['mx.google.com; dmarc=pass'], from, G), false, 'dmarc without the domain');
  assert.equal(senderVerified(['mx.google.com; dkim=pass header.d=com'], from, G), false, 'a top-level domain alone');
  assert.equal(senderVerified(['mx.google.com; dmarc=pass header.from=example.com'], from, []), false, 'no trusted provider');
  
  // forged pass below the provider's own fail
  assert.equal(senderVerified([
    'mx.google.com; dkim=none; spf=fail smtp.mailfrom=example.com; dmarc=fail header.from=example.com', 
    'mx.google.com; dmarc=pass header.from=example.com'
  ], from, G), false, `a forged pass below the provider's own fail`);

  // forged pass under another of the provider's names
  assert.equal(senderVerified([
    'mx.google.com; dkim=none', 
    'google.com; dkim=pass header.d=example.com'
  ], from, G), false, `a forged pass under another of the provider's names`);
  
  // edge case, but keeps forwarded and relayed emails to work even if fail below the top is found
  assert.equal(senderVerified([
    'mx.google.com; dmarc=pass header.from=example.com', 
    'mx.google.com; dmarc=fail header.from=example.com'
  ], from, G), true, `the provider's own pass on top`);
});

test('a forged Authentication-Results header in a parsed mail does not confirm the sender', async () => {
  const raw = [
    'Authentication-Results: mx.google.com; dkim=none; spf=fail smtp.mailfrom=example.com; dmarc=fail (p=NONE) header.from=example.com',
    'Received: from mail.attacker.test by mx.google.com',
    'Authentication-Results: mx.google.com; dmarc=pass header.from=example.com', // forged entry
    'From: Ada <ada@example.com>',
    'To: agent@example.com',
    'Subject: hi',
    '',
    'hello',
  ].join('\r\n');

  const mail = await simpleParser(Buffer.from(raw));

  // As allowed() in email.ts reads them: mailparser keeps the headers' order, top first.
  const results = ([] as unknown[]).concat(mail.headers.get('authentication-results') ?? []).filter((x): x is string => typeof x === 'string');
  assert.equal(results.length, 2);
  assert.match(results[0], /dmarc=fail/);
  assert.equal(senderVerified(results, 'ada@example.com', ['google.com']), false);
});

test('mail servers on internal networks are refused', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.1.1', '100.64.0.5', '0.0.0.0', '::1', '0::1', '0:0:0:0:0:0:0:1', '0:0:0:0:0:0:0:0', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '0:0:0:0:0:ffff:7f00:1']) assert.equal(internalAddress(ip), true, ip);
  for (const ip of ['203.0.113.7', '198.51.100.20', '2a00:1450::1']) assert.equal(internalAddress(ip), false, ip);
});

const SENT = 'Shall I book the room for Friday?\n\n1. Yes\n2. No\n\nAnswer with the number.';

test('a quote of the agent\'s own mail is left out, wrapped or not', () => {
  const reply = 'Yes, do it.\n\nOn Mon, 7 Dec 2026 at 22:01, Taskdesk <agent@example.com> wrote:\n> Shall I book the room for\n> Friday?\n>\n> 1. Yes\n> 2. No\n>\n> Answer with the number.\n';
  assert.deepEqual(splitMail(reply, [SENT]), { text: 'Yes, do it.', own: 'Yes, do it.', rest: '' });
  assert.deepEqual(splitMail('2\n\nOn Mon, 7 Dec 2026 at 22:01, Taskdesk Agent\n<agent@example.com> wrote:\n> Shall I book the room for Friday? 1. Yes 2. No Answer with the number.', [SENT]), { text: '2', own: '2', rest: '' });
  assert.equal(splitMail('Ja\n\nAm 07.12.2026 um 22:01 schrieb Taskdesk <agent@example.com>:\n> Frage', ['Frage']).rest, '');
  // Other languages: the header is known by its shape (the address, a date, ":" at the end) right above the quote.
  for (const head of ['Le lun. 7 déc. 2026 à 22:01, Taskdesk <agent@example.com> a écrit :', 'În lun., 7 dec. 2026 la 22:01, Taskdesk <agent@example.com> a\nscris:'])
    assert.deepEqual(splitMail(`Sí\n\n${head}\n> Frage`, ['Frage']), { text: 'Sí', own: 'Sí', rest: '' }, head);
  // The shape alone is not a quote header: it needs the date and the quote below it.
  assert.equal(splitMail('Ask Ada <ada@example.com>:\n> Which day?').own, 'Ask Ada <ada@example.com>:');
  // Outlook's original message in another language: its separator by shape (a phrase between dashes), its fields by
  // shape (a short label and ":"), so the agent's own mail below them is left out as in English.
  assert.deepEqual(splitMail('Sí, resérvala.\n\n-----Mensaje original-----\nDe: Taskdesk <agent@example.com>\nEnviado: lunes, 7 de diciembre de 2026 22:01\nPara: Ada\nAsunto: Sala\n\nFrage', ['Frage']), { text: 'Sí, resérvala.', own: 'Sí, resérvala.', rest: '' });
  assert.equal(commandOf('stop\nPlease look at the invoice from Bob'), null);
  assert.equal(commandOf('Please stop'), null);
  assert.equal(commandOf(''), null);
});

test('auto-replies, lists and bounces are never answered', () => {
  assert.equal(isAutomatic(headers({ 'auto-submitted': 'auto-replied' }), 'ada@example.com'), true);
  assert.equal(isAutomatic(headers({ 'auto-submitted': 'no' }), 'ada@example.com'), false);
  assert.equal(isAutomatic(headers({ precedence: 'bulk' }), 'ada@example.com'), true);
  assert.equal(isAutomatic(headers({ 'list-id': '<x.example.com>' }), 'ada@example.com'), true);
  assert.equal(isAutomatic(headers({}), 'MAILER-DAEMON@example.com'), true);
  assert.equal(isAutomatic(headers({}), 'noreply@example.com'), true);
  assert.equal(isAutomatic(headers({}), 'ada@example.com'), false);
});

test('servers of the common providers; Outlook says why it cannot', () => {
  assert.deepEqual(serversFor('agent@gmail.com'), { imap: { host: 'imap.gmail.com', port: 993, secure: true }, smtp: { host: 'smtp.gmail.com', port: 465, secure: true }, authserv: ['google.com'] }); // private-scan: allow made-up address at a public provider domain
  assert.equal(serversFor('agent@icloud.com').smtp.port, 587); // private-scan: allow made-up address at a public provider domain
  assert.equal(serversFor('a@gmx.de').imap.host, 'imap.gmx.net'); // private-scan: allow made-up address at a public provider domain
  assert.throws(() => serversFor('a@outlook.com'), /no longer allow app passwords/); // private-scan: allow made-up address at a public provider domain
  assert.throws(() => serversFor('a@example.org'), /does not know the mail servers of example.org/);
  assert.deepEqual(serversFor('a@example.org', { imapHost: 'imap.example.org', smtpHost: 'smtp.example.org', smtpPort: 587 }), {
    imap: { host: 'imap.example.org', port: 993, secure: true },
    smtp: { host: 'smtp.example.org', port: 587, secure: false },
    authserv: ['example.org'],
  });
  assert.throws(() => serversFor('a@example.org', { imapHost: 'bad host!', smtpHost: 'x' }), /does not know/);
  // A Google Workspace domain on Gmail's servers: Google's own headers count, not gmail.com's.
  assert.deepEqual(serversFor('a@example.org', { imapHost: 'imap.gmail.com', smtpHost: 'smtp.gmail.com' }).authserv, ['google.com']);
  assert.deepEqual(serversFor('a@example.org', { imapHost: 'imap.gmail.com', smtpHost: 'smtp.gmail.com', authserv: 'example.net' }).authserv, ['example.net']);
  assert.deepEqual(serversFor('a@example.org', { imapHost: 'mail.example.org:143', smtpHost: 'mail.example.org:587' }), {
    imap: { host: 'mail.example.org', port: 143, secure: false },
    smtp: { host: 'mail.example.org', port: 587, secure: false },
    authserv: ['example.org'],
  });
});

test('addresses and mail text', () => {
  assert.equal(isAddress('ada@example.com'), true);
  assert.equal(isAddress('ada at example'), false);
  assert.equal(isAddress('"a"@example.com'), false);
  assert.equal(toEmail('See [the PR](https://example.com/1) and ![x](https://example.com/a.png)\n\n\n\nok'), 'See the PR (https://example.com/1) and https://example.com/a.png\n\nok');
});
