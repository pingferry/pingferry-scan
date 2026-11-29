// pingferry readiness scan: the browser half. Classifies the senders from the
// Exchange admin center's SMTP AUTH clients CSV and recommends one route per
// sender. It runs entirely in the page: the CSV is never uploaded.
//
// The logic mirrors Get-SenderClass and Get-Recommendation in
// ../Invoke-PingferryScan.ps1; ../tests/cases.json keeps both in step.
// Needs globalThis.PINGFERRY_RULES (rules.js) loaded first.

(function (root) {
  'use strict';

  const ROUTE_TEXT = {
    'disable': 'Switch SMTP AUTH off on this mailbox',
    'ok-oauth': 'Nothing to do: already uses OAuth',
    'update': 'Update the device or app and send with OAuth',
    'update-check': 'Newer models or firmware can use OAuth',
    'oem-relay': "The maker's own mail service",
    'graph-code': 'Change the code to use OAuth or Graph sendMail',
    'client': 'Looks like a person or mail client: switch to modern auth',
    'not-focus': "Copier or scanner: maker's OAuth or a Microsoft connector",
    'connector': 'Microsoft connector, if the IP is fixed',
    'hve': 'Microsoft HVE (internal mail only)',
    'pingferry': 'Send through pingferry',
  };
  const HVE_MIN_PER_DAY = 100;

  // Dashboard groups, same table as $script:Groups in the script.
  const GROUPS = [
    ['pingferry', 'pingferry recommended', 'Will stop sending; no firmware update needed — point its SMTP settings to pingferry', ['pingferry']],
    ['update', 'Update needed', 'Can use OAuth after an update or a settings change', ['update', 'update-check', 'graph-code', 'client', 'oem-relay', 'not-focus', 'connector', 'hve']],
    ['cleanup', 'Silent: check, then switch off', 'Allowed to use SMTP AUTH, nothing sent. Devices that only mail on a fault go to pingferry', ['disable']],
    ['done', 'Nothing to do', 'Already on OAuth', ['ok-oauth']],
  ].map(([id, title, sub, routes]) => ({ id, title, sub, routes }));
  const groupOf = (route) => (GROUPS.find((g) => g.routes.includes(route)) || GROUPS[3]).id;

  // Flat annual tenant tiers (docs/business-model.md). Per Microsoft 365 tenant,
  // billed annually by default so customers give every device its own login and
  // silence-alert rule without per-device metering friction.
  const PRICING_TIERS = [
    { id: 'starter', name: 'Starter', maxDevices: 3, annualEur: 140, monthlyEur: 14, annual: 160, monthly: 16 },
    { id: 'essentials', name: 'Essentials', maxDevices: 10, annualEur: 350, monthlyEur: 35, annual: 390, monthly: 39 },
    { id: 'operations', name: 'Operations', maxDevices: 50, annualEur: 890, monthlyEur: 89, annual: 990, monthly: 99 },
    { id: 'enterprise', name: 'Enterprise', maxDevices: 200, annualEur: 2290, monthlyEur: 229, annual: 2490, monthly: 249 },
  ];

  function recommendPlan(devices, isMsp) {
    if (isMsp) return { id: 'msp', name: 'MSP Partner', maxDevices: Infinity, annualEur: null, monthlyEur: null, annual: null, monthly: null };
    const n = Math.max(0, Number(devices) || 0);
    for (const t of PRICING_TIERS) {
      if (n <= t.maxDevices) return t;
    }
    return { id: 'custom', name: 'Custom / Multi-Site', maxDevices: Infinity, annualEur: null, monthlyEur: null, annual: null, monthly: null };
  }

  function localTokens(address) {
    const local = String(address).split('@')[0].toLowerCase();
    return local.split(/[^a-z0-9]+/).filter(Boolean);
  }

  function tokenMatch(tokens, ruleToken) {
    return tokens.some((t) => t === ruleToken || (ruleToken.length >= 4 && t.startsWith(ruleToken)));
  }

  function escapeRe(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  // Whole-word, case-insensitive contains: "Down" matches "Sensor Down",
  // not "Shutdown".
  function subjectMatch(subject, pattern) {
    const rx = new RegExp('(?<![a-z0-9])' + escapeRe(pattern.toLowerCase()) + '(?![a-z0-9])');
    return rx.test(subject.toLowerCase());
  }

  function classify(address, subjects, rules) {
    rules = rules || root.PINGFERRY_RULES;
    subjects = subjects || [];
    const tokens = localTokens(address);
    const total = subjects.reduce((n, s) => n + Number(s.count), 0);
    const scored = [];
    for (const r of rules.entries) {
      const hitTok = r.senders.find((tok) => tokenMatch(tokens, tok)) || null;
      let matched = 0, bestPattern = null, bestConf = null, bestCount = 0;
      for (const s of subjects) {
        const p = r.subjects.find((p) => subjectMatch(s.pattern, p.pattern));
        if (p) {
          matched += Number(s.count);
          if (Number(s.count) > bestCount) { bestCount = Number(s.count); bestPattern = p.pattern; bestConf = p.confidence; }
        }
      }
      const share = total > 0 ? matched / total : 0;
      let score = hitTok ? 1 : 0;
      if (share >= 0.5) score += 2; else if (matched > 0) score += 1;
      if (score > 0) {
        scored.push({ rule: r, score, token: hitTok, matched, total, share, pattern: bestPattern,
          patternConfidence: bestConf, patternLength: bestPattern ? bestPattern.length : 0 });
      }
    }
    if (scored.length === 0) {
      return { id: null, label: 'Unknown', category: null, status: 'unknown', confidence: 'none',
        evidence: 'No rule matched the sender name or subjects.', candidates: [] };
    }
    const max = Math.max(...scored.map((s) => s.score));
    let top = scored.filter((s) => s.score === max);
    const best = top.slice().sort((a, b) => (b.matched - a.matched) || (b.patternLength - a.patternLength))[0];
    top = top.filter((s) => s.matched === best.matched && s.patternLength === best.patternLength);

    const evidence = [];
    if (best.matched > 0) evidence.push(`${best.matched} of ${best.total} mails match "${best.pattern}"`);
    if (best.token) evidence.push(`sender name contains "${best.token}"`);
    let confidence = 'low';
    if (best.share >= 0.5) confidence = best.patternConfidence === 'confirmed' ? 'high' : 'medium';

    if (top.length === 1) {
      const r = best.rule;
      const generic = r.status === 'copier' || r.status === 'app';
      return { id: r.id, label: generic ? r.brand : `${r.brand} ${r.product}`.trim(), category: r.category,
        status: r.status, confidence, evidence: evidence.join('; '), candidates: [r.id],
        source: r.source || null, checked: r.checked || null };
    }
    const uniq = (a) => [...new Set(a)];
    const cats = uniq(top.map((s) => s.rule.category));
    const stats = uniq(top.map((s) => s.rule.status));
    const names = uniq(top.map((s) => s.rule.brand));
    let status = 'mixed';
    if (stats.length === 1) status = stats[0];
    else if (stats.every((s) => s === 'basic-only' || s === 'no-info')) status = 'no-info';
    let label = 'Unknown', category = null;
    if (cats.length === 1) { category = cats[0]; label = rules.categories[cats[0]] + ', brand unclear'; }
    evidence.push('could be: ' + names.slice(0, 5).join(', '));
    return { id: null, label, category, status, confidence: 'low', evidence: evidence.join('; '),
      candidates: top.map((s) => s.rule.id) };
  }

  function recommend(cls, o) {
    const auth = o.auth || 'unknown', messages = o.messages || 0, perDay = o.perDay || 0;
    const scope = o.scope || 'unknown', staticIp = o.staticIp || 'unknown';
    const r = { route: null, alternative: null, identify: false, note: null };
    if (messages <= 0 && !o.usage) {
      // Silent, but it may be an alarm-only device that mails twice a year.
      if (o.allowed) { r.route = 'disable'; r.alternative = 'pingferry'; r.note = 'Sent nothing in the scan window. If a device uses this login only for alarms (fire panel, freezer, UPS), trigger a test alarm: if it mails, send it through pingferry; if not, switch SMTP AUTH off.'; }
      return r;
    }
    if (auth === 'oauth') { r.route = 'ok-oauth'; return r; }
    // Wherever pingferry can help, recommend it first and show the other
    // route as the alternative.
    switch (cls.status) {
      case 'copier': r.route = 'not-focus'; return r;
      case 'oauth': r.route = 'update'; return r;
      case 'client': r.route = 'client'; return r;
      case 'oauth-partial': r.route = 'pingferry'; r.alternative = 'update-check'; r.note = 'Newer models or firmware can use OAuth directly. Check the model first; older ones need pingferry.'; return r;
      case 'oem-relay': r.route = 'pingferry'; r.alternative = 'oem-relay'; return r;
      case 'app': r.route = 'pingferry'; r.alternative = 'graph-code'; r.note = 'If you own the code, it can be rewritten to use OAuth or Graph sendMail (development and testing work).'; return r;
    }
    if (cls.status === 'unknown' || cls.status === 'mixed' || cls.confidence === 'low' || cls.confidence === 'none') r.identify = true;
    r.route = 'pingferry';
    if (scope === 'internal' && perDay >= HVE_MIN_PER_DAY && staticIp !== 'likely') {
      r.alternative = 'hve';
      r.note = 'Alternative for internal mail only: Microsoft HVE. Needs an HVE account per sender and stops accepting Basic auth in September 2028.';
    } else if (staticIp !== 'no') {
      r.alternative = 'connector';
      r.note = staticIp === 'likely'
        ? 'Alternative: one public IP for the whole window, so a Microsoft connector may work if that IP is fixed. Needs a connector in the tenant, DNS changes and a device that can send on port 25; no delivery proof or silence alerts.'
        : 'Alternative: a Microsoft connector, if the device has a fixed public IP. Needs a connector in the tenant and DNS changes.';
    }
    return r;
  }

  // RFC 4180-ish CSV: quotes, doubled quotes, commas or semicolons, CRLF.
  function parseCsv(text) {
    text = text.replace(/^﻿/, '');
    const firstLine = text.split(/\r?\n/, 1)[0];
    const sep = (firstLine.split(';').length > firstLine.split(',').length) ? ';' : ',';
    const rows = []; let row = [], field = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
        else field += c;
      } else if (c === '"') q = true;
      else if (c === sep) { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(field); field = '';
        if (row.some((f) => f !== '')) rows.push(row);
        row = [];
      } else field += c;
    }
    row.push(field);
    if (row.some((f) => f !== '')) rows.push(row);
    if (rows.length === 0) return [];
    const head = rows[0];
    return rows.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] === undefined ? '' : r[i]])));
  }

  // Same loose column matching as ConvertFrom-SmtpAuthRows.
  function fromSmtpAuthRows(rows) {
    if (rows.length === 0) return [];
    const cols = Object.keys(rows[0]);
    const find = (want) => {
      for (const c of cols) {
        const n = c.toLowerCase().replace(/[^a-z0-9]/g, '');
        for (const w of want) {
          const rx = new RegExp('^' + w.split('*').map(escapeRe).join('.*') + '$');
          if (rx.test(n)) return c;
        }
      }
      return null;
    };
    const cSender = find(['senderaddress', 'sender*', '*address', 'absender*', '*adresse']);
    const cAuth = find(['auth*', '*protocol*']);
    const cTls = [[find(['tls10*', '*tls10*']), '1.0'], [find(['tls11*', '*tls11*']), '1.1'], [find(['tls12*', '*tls12*']), '1.2']];
    const cCount = find(['messagessent', '*messages*', '*count*', '*nachrichten*']);
    if (!cSender) throw new Error('Could not find the sender column. Columns found: ' + cols.join(', '));
    const by = new Map();
    for (const r of rows) {
      const addr = String(r[cSender]).trim().toLowerCase();
      if (!addr.includes('@')) continue;
      if (!by.has(addr)) by.set(addr, { sender: addr, basic: false, oauth: false, tls: [], messages: 0 });
      const e = by.get(addr);
      const a = cAuth ? String(r[cAuth]).toLowerCase() : '';
      if (/tlsauthlogin|basic/.test(a)) e.basic = true;
      if (/xoauth2|modern|oauth/.test(a)) e.oauth = true;
      for (const [c, v] of cTls) {
        if (!c) continue;
        const num = String(r[c]).replace(/[^0-9.]/g, '');
        if (num && Number(num) > 0 && !e.tls.includes(v)) e.tls.push(v);
      }
      if (cCount) { const n = String(r[cCount]).replace(/[^0-9]/g, ''); if (n) e.messages += Number(n); }
    }
    return [...by.values()].map((e) => ({
      sender: e.sender, auth: e.basic && e.oauth ? 'both' : e.basic ? 'basic' : e.oauth ? 'oauth' : 'unknown',
      tls: e.tls.sort(), messages: e.messages,
    }));
  }

  // From CSV text to report rows and the pingferry-plan.json object.
  function analyzeCsv(text, days, rules) {
    const senders = fromSmtpAuthRows(parseCsv(text));
    // The export doesn't say which date range it covers, so mails per day
    // stay unknown (0) unless the caller passes the range in days.
    days = Number(days) > 0 ? Number(days) : 0;
    const rows = senders.sort((a, b) => a.sender.localeCompare(b.sender)).map((s, i) => {
      const cls = classify(s.sender, [], rules);
      const perDay = days ? Math.round((s.messages / days) * 100) / 100 : 0;
      const rec = recommend(cls, { auth: s.auth, messages: s.messages, perDay, scope: 'unknown', staticIp: 'unknown', allowed: true, usage: false });
      return { sender_id: 'S' + String(i + 1).padStart(2, '0'), address: s.sender, cls, rec, auth: s.auth, tls: s.tls, messages: s.messages, perDay };
    });
    const plan = {
      format: 'pingferry-plan/1', scan_version: '0.1.0', scanned_at: new Date().toISOString(), source: 'csv',
      trace_days: null, includes_addresses: false,
      senders: rows.map((r) => ({
        sender_id: r.sender_id, device_type: r.cls.category, device: r.cls.label, catalogue_id: r.cls.id,
        confidence: r.cls.confidence, group: groupOf(r.rec.route), recommendation: r.rec.route, alternative: r.rec.alternative,
        needs_identifying: r.rec.identify, messages_per_day: r.perDay, max_message_size_mb: null,
        tls_versions: r.tls, auth: r.auth, recipient_scope: 'unknown', site: null, static_ip: 'unknown',
        last_seen: null, security_finding: false,
      })),
    };
    return { rows, plan };
  }

  // Plan -> 'quote.html#plan=...' (base64url of the JSON). Same encoding as
  // Get-QuoteLink in the script. Never includes addresses.
  function encodePlan(plan) {
    const clean = Object.assign({}, plan, { includes_addresses: false, senders: plan.senders.map((s) => {
      const c = Object.assign({}, s); delete c.address; delete c.site_ip; return c; }) });
    const bytes = new TextEncoder().encode(JSON.stringify(clean));
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  }

  function decodePlan(b64) {
    const bin = atob(b64.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  // Strict check of a plan that came from a link or a file: only known
  // fields, known values and sane sizes survive. pingferry's form
  // backend applies the same rules.
  const PLAN_LIMITS = { senders: 500, text: 120 };
  function sanitizePlan(p) {
    if (!p || typeof p !== 'object' || p.format !== 'pingferry-plan/1' || !Array.isArray(p.senders)) throw new Error('This is not a pingferry plan.');
    if (p.senders.length > PLAN_LIMITS.senders) throw new Error('The plan has too many senders.');
    const str = (v) => (typeof v === 'string' && v.length <= PLAN_LIMITS.text ? v : null);
    const num = (v) => (typeof v === 'number' && isFinite(v) && v >= 0 && v < 1e7 ? v : 0);
    const oneOf = (v, list) => (list.includes(v) ? v : null);
    const routes = Object.keys(ROUTE_TEXT);
    return {
      format: 'pingferry-plan/1', source: oneOf(p.source, ['script', 'csv']) || 'script',
      scan_version: str(p.scan_version), scanned_at: str(p.scanned_at), includes_addresses: false,
      senders: p.senders.map((s, i) => ({
        sender_id: /^S\d{1,4}$/.test(s.sender_id) ? s.sender_id : 'S' + (i + 1),
        device_type: str(s.device_type), device: str(s.device) || 'Unknown', catalogue_id: str(s.catalogue_id),
        confidence: oneOf(s.confidence, ['high', 'medium', 'low', 'none']) || 'none',
        group: oneOf(s.group, GROUPS.map((g) => g.id)) || 'done',
        recommendation: oneOf(s.recommendation, routes), alternative: oneOf(s.alternative, routes),
        needs_identifying: s.needs_identifying === true,
        messages_per_day: num(s.messages_per_day), max_message_size_mb: num(s.max_message_size_mb),
        tls_versions: Array.isArray(s.tls_versions) ? s.tls_versions.filter((t) => ['1.0', '1.1', '1.2', '1.3'].includes(t)) : [],
        auth: oneOf(s.auth, ['basic', 'oauth', 'both', 'unknown']) || 'unknown',
        recipient_scope: oneOf(s.recipient_scope, ['internal', 'external', 'unknown']) || 'unknown',
        site: /^site-[A-Z]\d{0,3}$/.test(s.site) ? s.site : null,
        static_ip: oneOf(s.static_ip, ['likely', 'no', 'unknown']) || 'unknown',
        last_seen: /^\d{4}-\d{2}-\d{2}$/.test(s.last_seen) ? s.last_seen : null,
        security_finding: s.security_finding === true,
      })),
    };
  }

  const api = { ROUTE_TEXT, PRICING_TIERS, recommendPlan, encodePlan, decodePlan, sanitizePlan, GROUPS, groupOf, classify, recommend, parseCsv, fromSmtpAuthRows, analyzeCsv, localTokens, subjectMatch };
  root.PingferryScan = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
