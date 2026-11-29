# Builds fixtures/acme-raw.json: a made-up 40-person tenant in the shape that
# Invoke-PingferryScan.ps1 -SaveRaw writes. Run: python3 make_fixture.py
import json, random, datetime as dt
random.seed(7)
end = dt.datetime(2026, 12, 14, 12, 0, tzinfo=dt.timezone.utc)
days = 30
trace = []
def add(sender, rcpt, subj, ip, when, size=12000):
    trace.append(dict(received=when.isoformat().replace('+00:00','Z'), sender=sender, recipient=rcpt,
                      subject=subj, status='Delivered', fromIP=ip, size=size))
for d in range(days):
    day = end - dt.timedelta(days=d)
    # APC UPS card: daily self-test at 03:00, a few battery events
    add('ups-dc@acme.com', 'it@acme.com', 'UPS: Passed a self-test', '203.0.113.40', day.replace(hour=3, minute=0))
    # Veeam: 3 jobs a day
    for h in (1, 2, 4):
        add('backup@acme.com', 'it@acme.com', '[Success] Backup job ##', '203.0.113.40', day.replace(hour=h))
    # Copier shared by two sites
    for i in range(6):
        add('scanner@acme.com', 'staff%d@acme.com' % i, 'Scan from KM_C### ##-##-####', random.choice(['203.0.113.40', '198.51.100.20']), day.replace(hour=9+i))
    # Factory line: 150 internal status mails a day from changing IPs
    for i in range(150):
        add('plc-line2@acme.com', 'shift@acme.com', 'Störung Linie # Pumpe #', '192.0.2.%d' % (10 + d % 4), day.replace(hour=i % 24, minute=i % 60))
    # Report script
    add('reports@acme.com', 'boss@gmail.com', 'Daily report sales ##.##.####', '203.0.113.40', day.replace(hour=7), size=5_200_000)
    # A person using an old mail client with SMTP AUTH
    add('bob@acme.com', 'client%d@example.org' % d, 'Re: offer %d for project %s' % (d, 'abcdefghij'[d % 10]), '203.0.113.99', day.replace(hour=14))
for i in range(3):
    add('ups-dc@acme.com', 'it@acme.com', 'UPS: On battery power', '203.0.113.40', end - dt.timedelta(days=5*i, hours=6))
# APC card at a branch on a dynamic IP, mailing the installer: pingferry
for d in range(days):
    add('ups-branch@acme.com', 'alerts@installer.example', 'UPS: Passed a self-test', '198.51.100.%d' % (60 + d // 7), (end - dt.timedelta(days=d)).replace(hour=2))
# Unknown legacy sender at the plant, one IP
for d in range(0, days, 2):
    add('anlage7@acme.com', 'service@integrator.example', 'Meldung ## aktiv', '192.0.2.50', end - dt.timedelta(days=d, hours=5))

humans = ['user%02d@acme.com' % i for i in range(30)]
mailboxes = [dict(address=a, disabled=None) for a in humans + ['ups-dc@acme.com', 'backup@acme.com', 'info@acme.com', 'reports@acme.com', 'bob@acme.com', 'alice@acme.com']]
mailboxes += [dict(address=a, disabled=False) for a in ['scanner@acme.com', 'oldfax@acme.com', 'plc-line2@acme.com', 'anlage7@acme.com', 'ups-branch@acme.com']]
signins = [dict(upn='ups-dc@acme.com', ip='203.0.113.40', country='DE', errorCode=0, time='2026-12-13T03:00:01Z') for _ in range(10)]
for i, c in enumerate(['RU', 'CN', 'BR', 'VN'] * 75):
    signins.append(dict(upn='info@acme.com', ip='198.18.%d.%d' % (i % 200, i % 250), country=c, errorCode=50126, time='2026-12-1%dT0%d:00:00Z' % (i % 9, i % 9)))
raw = dict(
    scanVersion='0.1.0', scannedAt=end.isoformat().replace('+00:00', 'Z'), traceDays=days,
    tenant=dict(orgSmtpAuthDisabled=False, defaultDomain='acme.com', acceptedDomains=['acme.com', 'acme.onmicrosoft.com']),
    mailboxes=mailboxes,
    usage=[dict(upn=a, lastActivity='2026-12-13') for a in ['ups-dc@acme.com', 'backup@acme.com', 'scanner@acme.com', 'reports@acme.com', 'bob@acme.com', 'alice@acme.com', 'plc-line2@acme.com']],
    signIns=signins,
    eac=[dict(sender='ups-dc@acme.com', auth='basic', tls=['1.2'], messages=33),
         dict(sender='backup@acme.com', auth='basic', tls=['1.2'], messages=90),
         dict(sender='scanner@acme.com', auth='basic', tls=['1.2'], messages=180),
         dict(sender='plc-line2@acme.com', auth='basic', tls=['1.0'], messages=4500),
         dict(sender='reports@acme.com', auth='basic', tls=['1.2'], messages=30),
         dict(sender='bob@acme.com', auth='basic', tls=['1.2'], messages=30),
         dict(sender='alice@acme.com', auth='oauth', tls=['1.2'], messages=12)],
    trace=trace, notes=['Fixture: made-up tenant.'], queries=['(fixture, no queries)'])
json.dump(raw, open('fixtures/acme-raw.json', 'w'), indent=1, ensure_ascii=False)
print(len(trace), 'trace rows')
