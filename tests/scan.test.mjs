// Tests for the browser half: node --test tests/scan.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
require('../web/rules.js');
const scan = require('../web/scan.js');
const shared = JSON.parse(readFileSync(new URL('./cases.json', import.meta.url), 'utf8'));
const cases = shared.cases;

test('dashboard groups match the script', () => {
  for (const route of Object.keys(scan.ROUTE_TEXT)) assert.equal(scan.groupOf(route), shared.groups[route], route);
});

for (const c of cases) {
  test(`shared case: ${c.name}`, () => {
    const cls = scan.classify(c.address, c.subjects);
    const rec = scan.recommend(cls, { auth: c.auth, messages: c.messages, perDay: c.perDay, scope: c.scope, staticIp: c.staticIp, allowed: c.allowed, usage: c.usage });
    const got = { id: cls.id, category: cls.category, status: cls.status, confidence: cls.confidence, route: rec.route, alternative: rec.alternative, identify: rec.identify };
    for (const [k, v] of Object.entries(c.expect)) assert.equal(got[k], v, k);
  });
}

test('CSV: quoted fields, merged senders, loose headers', () => {
  const csv = '﻿"Sender address","Domain","Authentication protocol","TLS 1.0","TLS 1.1","TLS 1.2","Messages sent"\r\n' +
    '"UPS@acme.com","acme.com","TlsAuthLogin","0%","0%","100%","33"\r\n' +
    '"ups@acme.com","acme.com","XOAUTH2","0%","0%","100%","2"\r\n' +
    '"scanner@acme.com","acme.com","Basic Auth","100%","0%","0%","1,200"\r\n';
  const s = scan.fromSmtpAuthRows(scan.parseCsv(csv));
  assert.equal(s.length, 2);
  const ups = s.find((x) => x.sender === 'ups@acme.com');
  assert.equal(ups.auth, 'both');
  assert.equal(ups.messages, 35);
  const sc = s.find((x) => x.sender === 'scanner@acme.com');
  assert.deepEqual(sc.tls, ['1.0']);
  assert.equal(sc.messages, 1200);
});

test('CSV: semicolon separated (German Excel)', () => {
  const s = scan.fromSmtpAuthRows(scan.parseCsv('Absenderadresse;Authentifizierungsprotokoll;Gesendete Nachrichten\nups@acme.com;TlsAuthLogin;5\n'));
  assert.equal(s.length, 1);
});

test('CSV analysis: plan has no addresses', () => {
  const csv = 'Sender address,Authentication protocol,TLS 1.2,Messages sent\nups@acme.com,TlsAuthLogin,100%,7\nveeam@acme.com,TlsAuthLogin,100%,21\n';
  const { rows, plan } = scan.analyzeCsv(csv, 7);
  assert.equal(rows.length, 2);
  assert.equal(rows.find((r) => r.address === 'veeam@acme.com').rec.route, 'update');
  assert.equal(rows.find((r) => r.address === 'ups@acme.com').rec.route, 'pingferry');
  assert.ok(!JSON.stringify(plan).includes('@'));
});

test('CSV: missing sender column gives a clear error', () => {
  assert.throws(() => scan.fromSmtpAuthRows(scan.parseCsv('a,b\n1,2\n')), /sender column/);
});

test('quote link: encode/decode round trip and strict check of a real plan', () => {
  const plan = JSON.parse(readFileSync(new URL('./fixtures/acme-plan.json', import.meta.url), 'utf8').replace(/^\uFEFF/, ''));
  const back = scan.sanitizePlan(scan.decodePlan(scan.encodePlan(plan)));
  assert.equal(back.senders.length, plan.senders.length);
  for (let i = 0; i < plan.senders.length; i++) {
    for (const k of ['sender_id', 'device', 'group', 'recommendation', 'alternative', 'confidence', 'site', 'auth', 'static_ip']) {
      assert.equal(back.senders[i][k], plan.senders[i][k], `${plan.senders[i].sender_id} ${k}`);
    }
  }
});

test('quote link: hostile plan values are dropped', () => {
  const evil = { format: 'pingferry-plan/1', source: 'script', senders: [{ sender_id: '<img>', device: 'x'.repeat(500), group: 'pingferry',
    recommendation: 'javascript:alert(1)', site: '"><script>', tls_versions: ['9.9', '1.2'], messages_per_day: 'NaN', address: 'a@b.c' }] };
  const s = scan.sanitizePlan(evil).senders[0];
  assert.equal(s.sender_id, 'S1'); assert.equal(s.device, 'Unknown'); assert.equal(s.recommendation, null);
  assert.equal(s.site, null); assert.deepEqual(s.tls_versions, ['1.2']); assert.equal(s.messages_per_day, 0);
  assert.equal('address' in s, false);
  assert.throws(() => scan.sanitizePlan({ format: 'x', senders: [] }));
});

test('pricing tiers: flat annual tenant tiers and MSP partner override', () => {
  assert.equal(scan.recommendPlan(0).id, 'starter');
  assert.equal(scan.recommendPlan(1).annual, 160);
  assert.equal(scan.recommendPlan(1).annualEur, 140);
  assert.equal(scan.recommendPlan(3).id, 'starter');
  assert.equal(scan.recommendPlan(4).id, 'essentials');
  assert.equal(scan.recommendPlan(10).id, 'essentials');
  assert.equal(scan.recommendPlan(11).id, 'operations');
  assert.equal(scan.recommendPlan(50).annual, 990);
  assert.equal(scan.recommendPlan(50).annualEur, 890);
  assert.equal(scan.recommendPlan(51).id, 'enterprise');
  assert.equal(scan.recommendPlan(200).annual, 2490);
  assert.equal(scan.recommendPlan(200).annualEur, 2290);
  assert.equal(scan.recommendPlan(201).id, 'custom');
  assert.equal(scan.recommendPlan(5, true).id, 'msp');
});

