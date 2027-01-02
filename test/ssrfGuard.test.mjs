// Run: node --test test/ssrfGuard.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { isBlockedIp, validatePublicHttpsUrl, fetchPublicHttpsBuffer } from '../lib/ssrfGuard.js';

test('blocked IPv4 ranges', () => {
  for (const ip of ['127.0.0.1', '10.0.0.5', '172.16.1.1', '172.31.255.255', '192.168.1.1',
    '169.254.169.254', '100.64.0.1', '100.127.255.255', '0.0.0.0', '192.0.2.1',
    '198.18.0.1', '224.0.0.1', '255.255.255.255', '8.8.8.8'.replace('8.8.8.8', '192.88.99.1')]) {
    assert.equal(isBlockedIp(ip), true, ip);
  }
});

test('public IPv4 allowed', () => {
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '100.128.0.1', '192.169.0.1']) {
    assert.equal(isBlockedIp(ip), false, ip);
  }
});

test('blocked IPv6', () => {
  for (const ip of ['::1', '::', 'fe80::1', 'fd00::1', 'fc00::1', 'ff02::1',
    '::ffff:127.0.0.1', '::ffff:10.0.0.1', '64:ff9b::a9fe:a9fe', '2001:db8::1']) {
    assert.equal(isBlockedIp(ip), true, ip);
  }
  assert.equal(isBlockedIp('2606:4700:4700::1111'), false);
  assert.equal(isBlockedIp('::ffff:8.8.8.8'), false);
});

test('url validation rejects http, credentials, ports, local names, private IPs', async () => {
  for (const u of ['http://example.com/a.mp3', 'https://user:pass@example.com/a.mp3',
    'https://example.com:8443/a.mp3', 'https://localhost/a.mp3', 'https://x.local/a.mp3',
    'https://127.0.0.1/a.mp3', 'https://169.254.169.254/latest/meta-data/',
    'https://[::1]/a.mp3', 'file:///etc/passwd', 'not a url', '']) {
    await assert.rejects(validatePublicHttpsUrl(u), undefined, u);
  }
});

test('public https url validates and pins addresses', async () => {
  // Public IP literal: no DNS, so the test does not depend on the
  // local resolver (some sandboxes answer with fake proxy addresses
  // in 198.18.0.0/15, which the guard correctly blocks).
  const { url, addresses } = await validatePublicHttpsUrl('https://8.8.8.8/a.mp3');
  assert.equal(url.hostname, '8.8.8.8');
  assert.ok(addresses.length >= 1);
  assert.ok(addresses.every(a => !isBlockedIp(a.address)));
});

test('fetch rejects redirect target validation path (http start)', async () => {
  await assert.rejects(fetchPublicHttpsBuffer('http://example.com/a.mp3', { timeoutMs: 5000 }));
});
