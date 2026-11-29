// Page logic for readiness-csv.html (/scan/, /de/scan/). Reads the CSV in the
// browser and builds the result with DOM nodes and textContent only, so nothing
// from the file can become HTML. Same three steps as the script's report: what
// stops, what we recommend pingferry for, the 14-day trial.
(function () {
  'use strict';
  const S = globalThis.PingferryScan;
  const $ = (id) => document.getElementById(id);
  const de = (document.documentElement.lang || '').toLowerCase().startsWith('de');
  let plan = null;

  const ROUTE_DE = {
    'disable': 'SMTP AUTH für dieses Postfach abschalten',
    'ok-oauth': 'Kein Handlungsbedarf: nutzt bereits OAuth',
    'update': 'Gerät/Software aktualisieren und auf OAuth umstellen',
    'update-check': 'Neuere Modelle oder Firmware unterstützen OAuth',
    'oem-relay': 'Eigener Mail-Dienst des Herstellers',
    'graph-code': 'Code auf OAuth oder Graph sendMail umstellen',
    'client': 'Wirkt wie ein Benutzer/Mail-Client: auf Modern Auth umstellen',
    'not-focus': 'Kopierer/Scanner: Hersteller-OAuth oder Microsoft-Connector',
    'connector': 'Microsoft-Connector (bei fester IP-Adresse)',
    'hve': 'Microsoft HVE (nur interner Versand)',
    'pingferry': 'Über pingferry senden',
  };

  const T = de ? {
    devices: (k) => `${k} ${k === 1 ? 'Gerät' : 'Geräte'}`,
    headline: (k) => `${k} ${k === 1 ? 'Gerät sendet' : 'Geräte senden'} ab Ende Dezember 2026 keine E-Mails mehr`,
    pfHead: (k) => `Für ${k} davon empfehlen wir pingferry`,
    otherHeadSome: (k) => `Die übrigen ${k} lassen sich aktualisieren`,
    otherHeadOnly: (k) => `${k} ${k === 1 ? 'Gerät lässt' : 'Geräte lassen'} sich aktualisieren`,
    silent: (list) => `${list.length} weitere ${list.length === 1 ? 'Postfach darf' : 'Postfächer dürfen'} per Passwort senden, haben aber nichts verschickt: ${list.join(', ')}. Abschalten – außer es ist ein Gerät, das nur bei einer Störung mailt.`,
    tooBig: 'Diese Datei ist größer als 20 MB. Handelt es sich um den Bericht „SMTP AUTH-Clients“?',
    noRows: 'In dieser Datei wurden keine Absenderadressen gefunden. Handelt es sich um den Export aus dem Exchange Admin Center?',
    route: (r) => ROUTE_DE[r] || S.ROUTE_TEXT[r],
  } : {
    devices: (k) => `${k} ${k === 1 ? 'device' : 'devices'}`,
    headline: (k) => `${k} ${k === 1 ? 'device' : 'devices'} will stop sending mail at the end of December 2026`,
    pfHead: (k) => `We recommend pingferry for ${k} of them`,
    otherHeadSome: (k) => `The other ${k} can be updated`,
    otherHeadOnly: (k) => `${k} ${k === 1 ? 'device' : 'devices'} can be updated`,
    silent: (list) => `${list.length} more ${list.length === 1 ? 'mailbox is' : 'mailboxes are'} allowed to send with a password but sent nothing: ${list.join(', ')}. Switch it off for them, unless one is a device that only mails on a fault.`,
    tooBig: 'That file is larger than 20 MB. Is it the SMTP AUTH clients report?',
    noRows: 'No sender addresses found in this file. Is it the SMTP AUTH clients report export?',
    route: (r) => S.ROUTE_TEXT[r],
  };

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }

  const byLabel = (a, b) => a.cls.label.localeCompare(b.cls.label) || a.address.localeCompare(b.address);

  function row(r, last) {
    const tr = el('tr');
    const dev = el('td', null, r.cls.label); dev.append(el('div', 'sub', r.address)); tr.append(dev);
    tr.append(el('td', 'num', r.messages > 0 ? r.messages : '-'));
    if (last !== undefined) tr.append(el('td', null, last));
    return tr;
  }

  function render(res) {
    const rows = res.rows;
    const pf = rows.filter((r) => S.groupOf(r.rec.route) === 'pingferry').sort(byLabel);
    const other = rows.filter((r) => S.groupOf(r.rec.route) === 'update').sort(byLabel);
    const silent = rows.filter((r) => S.groupOf(r.rec.route) === 'cleanup');
    const n = pf.length + other.length;

    $('headline').textContent = T.headline(n);
    $('pfSec').hidden = $('trial').hidden = pf.length === 0;
    $('pfHead').textContent = T.pfHead(pf.length);
    $('pfRows').replaceChildren(...pf.map((r) => row(r)));
    $('otherSec').hidden = other.length === 0;
    $('otherHead').textContent = pf.length ? T.otherHeadSome(other.length) : T.otherHeadOnly(other.length);
    $('otherRows').replaceChildren(...other.map((r) => row(r, T.route(r.rec.route))));
    if (pf.length) {
      const base = $('trialLink').getAttribute('data-pilot-href') || 'https://pingferry.com/pilot/';
      $('trialLink').href = base + '#plan=' + S.encodePlan(res.plan);
    }

    const sl = $('silent');
    sl.hidden = silent.length === 0;
    sl.textContent = T.silent(silent.map((r) => r.address));
    $('result').hidden = false;
    $('result').scrollIntoView({ behavior: 'smooth' });
  }

  function handle(file) {
    $('err').textContent = '';
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) { $('err').textContent = T.tooBig; return; }
    file.text().then((text) => {
      const res = S.analyzeCsv(text);
      if (res.rows.length === 0) throw new Error(T.noRows);
      plan = res.plan;
      render(res);
    }).catch((e) => { $('err').textContent = e.message; });
  }

  $('file').addEventListener('change', (e) => handle(e.target.files[0]));
  const drop = $('drop');
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); handle(e.dataTransfer.files[0]); });
  $('dl').addEventListener('click', () => {
    if (!plan) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(plan, null, 2)], { type: 'application/json' }));
    const a = el('a'); a.href = url; a.download = 'pingferry-plan.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
})();
