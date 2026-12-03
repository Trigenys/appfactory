import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  validateInventory, validateTriage, toCycloneDX, collectAdvisories, evaluateWatch,
  nvdMatches, compareVersions, osvSeverity, undeclaredActions, cvss3BaseScore, verifyInstalled,
} from '../security-assurance/component-watch.mjs';

const SHA = 'd23441a48e516b6c34aea4fa41551a30e30af803';
const inventory = () => ({
  schemaVersion: 1, scope: 'Synthetic desktop product',
  components: [
    { id: 'tuf-js', name: 'tuf-js', version: '6.0.3', purl: 'pkg:npm/tuf-js@6.0.3', source: 'package-lock.json' },
    { id: 'sqlite', name: 'sqlite', version: '3.50.4', kind: 'native', cpe: 'cpe:2.3:a:sqlite:sqlite:3.50.4', source: 'bundled with runtime' },
    { id: 'checkout', name: 'actions/checkout', version: '4.2.2', kind: 'action', pin: SHA, osv: { ecosystem: 'GitHub Actions', name: 'actions/checkout' }, source: '.github/workflows/ci.yml' },
  ],
});
const triage = (decisions = []) => ({ schemaVersion: 1, decisions });
const decision = over => ({ component: 'sqlite', advisory: 'CVE-2026-0001', status: 'ACCEPTED', owner: 'security owner', reviewedOn: '2026-12-01', expiresOn: '2027-01-31', justification: 'reviewed', ...over });

const nvdCve = (id, criteria, range = {}, severity = 'HIGH', vulnerable = true) => ({ cve: {
  id, metrics: { cvssMetricV31: [{ cvssData: { baseSeverity: severity } }] },
  configurations: [{ nodes: [{ cpeMatch: [{ vulnerable, criteria, ...range }] }] }],
} });

// Fake transport recording calls; no network in tests.
const fakeTransport = ({ osv = [[], [{ id: 'GHSA-aaaa-bbbb-cccc' }]], vulns = {}, nvd = [], failOsv = false, failNvd = false } = {}) => {
  const calls = [];
  return { calls,
    postJson: async (url, body) => { calls.push(['POST', url, body]); if (failOsv) throw Error('down'); return { results: osv.map(v => ({ vulns: v })) }; },
    getJson: async url => {
      calls.push(['GET', url]);
      if (url.includes('nvd.nist.gov')) { if (failNvd) throw Error('down'); return { totalResults: nvd.length, vulnerabilities: nvd }; }
      return vulns[decodeURIComponent(url.split('/').pop())] ?? { database_specific: { severity: 'HIGH' } };
    } };
};

test('inventory and triage contracts reject ambiguous input', () => {
  assert.doesNotThrow(() => validateInventory(inventory()));
  for (const mutate of [
    i => { i.components[1].id = 'tuf-js'; },
    i => { delete i.components[1].cpe; },
    i => { i.components[1].cpe = 'cpe:2.3:a:sqlite'; },
    i => { i.components[2].pin = 'v4'; },
    i => { i.components[0].purl = 'npm/tuf-js'; },
    i => { i.schemaVersion = 2; },
  ]) { const i = inventory(); mutate(i); assert.throws(() => validateInventory(i)); }
  assert.throws(() => validateTriage(triage([decision({ expiresOn: undefined })])), /expiresOn/);
  assert.throws(() => validateTriage(triage([decision({ status: 'NOT_AFFECTED' })])), /evidenceReference/);
  assert.throws(() => validateTriage(triage([decision(), decision()])), /duplicate/);
  assert.throws(() => validateTriage(triage([decision({ status: 'IGNORED' })])));
});

test('CycloneDX output is deterministic and order independent', () => {
  const a = toCycloneDX(inventory()), reordered = inventory();
  reordered.components.reverse();
  assert.deepEqual(toCycloneDX(inventory()), a);
  assert.equal(a.bomFormat, 'CycloneDX'); assert.equal(a.specVersion, '1.5');
  assert.match(a.serialNumber, /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.deepEqual(a.components.map(c => c['bom-ref']), ['checkout', 'sqlite', 'tuf-js']);
  assert.equal(a.components.find(c => c.name === 'sqlite').cpe, 'cpe:2.3:a:sqlite:sqlite:3.50.4');
  assert.notEqual(toCycloneDX(reordered).serialNumber, undefined);
});

test('version comparison and NVD matching keep only vulnerable ranges covering the version', () => {
  assert.equal(compareVersions('3.50.4', '3.50.10'), -1);
  assert.equal(compareVersions('3.51.0', '3.51'), 0);
  const cpe = 'cpe:2.3:a:sqlite:sqlite:3.50.4';
  assert.ok(nvdMatches(nvdCve('CVE-1', 'cpe:2.3:a:sqlite:sqlite:*:*:*:*:*:*:*:*', { versionEndExcluding: '3.51.0' }).cve, cpe));
  assert.ok(!nvdMatches(nvdCve('CVE-2', 'cpe:2.3:a:sqlite:sqlite:*:*:*:*:*:*:*:*', { versionEndExcluding: '3.50.4' }).cve, cpe));
  assert.ok(!nvdMatches(nvdCve('CVE-3', 'cpe:2.3:a:sqlite:sqlite:*:*:*:*:*:*:*:*', { versionStartIncluding: '3.51.0' }).cve, cpe));
  assert.ok(nvdMatches(nvdCve('CVE-4', 'cpe:2.3:a:sqlite:sqlite:3.50.4:*:*:*:*:*:*:*').cve, cpe));
  // Product only present as a non-vulnerable platform (e.g. an extension running on SQLite).
  assert.ok(!nvdMatches(nvdCve('CVE-5', 'cpe:2.3:a:sqlite:sqlite:*:*:*:*:*:*:*:*', {}, 'HIGH', false).cve, cpe));
  assert.ok(!nvdMatches(nvdCve('CVE-6', 'cpe:2.3:a:php:php:*:*:*:*:*:*:*:*').cve, cpe));
});

test('OSV severity normalizes GHSA labels and fails closed when unknown', () => {
  assert.equal(osvSeverity({ database_specific: { severity: 'MODERATE' } }), 'MEDIUM');
  assert.equal(osvSeverity({ affected: [{ ecosystem_specific: { severity: 'HIGH' } }] }), 'HIGH');
  assert.equal(osvSeverity({ severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:N' }] }), 'UNKNOWN');
});

test('collects OSV and opt-in NVD advisories without querying uncovered components blindly', async () => {
  const t = fakeTransport({ nvd: [
    nvdCve('CVE-2026-0001', 'cpe:2.3:a:sqlite:sqlite:*:*:*:*:*:*:*:*', { versionEndExcluding: '3.51.0' }),
    nvdCve('CVE-2026-0002', 'cpe:2.3:a:sqlite:sqlite:*:*:*:*:*:*:*:*', { versionEndExcluding: '3.40.0' }),
  ] });
  const withoutNvd = await collectAdvisories(inventory(), fakeTransport());
  assert.equal(withoutNvd.coverage.sqlite, 'NOT_COVERED');
  const r = await collectAdvisories(inventory(), t, { nvd: true });
  assert.deepEqual(r.coverage, { 'tuf-js': 'OSV', sqlite: 'NVD', checkout: 'OSV' });
  assert.deepEqual(r.advisories.map(a => [a.component, a.advisory, a.severity]), [['checkout', 'GHSA-aaaa-bbbb-cccc', 'HIGH'], ['sqlite', 'CVE-2026-0001', 'HIGH']]);
  const batch = t.calls.find(c => c[0] === 'POST')[2].queries;
  assert.deepEqual(batch, [{ package: { purl: 'pkg:npm/tuf-js@6.0.3' } }, { package: { ecosystem: 'GitHub Actions', name: 'actions/checkout' }, version: '4.2.2' }]);
});

test('a justified no-advisory-source exception is visible and does not make the run incomplete', async () => {
  const inv = inventory();
  inv.components.push({ id: 'internal-wf', name: 'org/internal', version: '1', kind: 'action', pin: '3'.repeat(40), noAdvisorySource: 'internal repository reviewed by its own pipeline', source: 'workflow' });
  const r = await collectAdvisories(inv, fakeTransport({ osv: [[], []] }), { nvd: true });
  assert.equal(r.coverage['internal-wf'], 'DECLARED_NONE');
  assert.equal(evaluateWatch(inv, triage(), r, { asOf: '2026-12-03' }).status, 'CLEAR');
  assert.ok(toCycloneDX(inv).components.find(c => c['bom-ref'] === 'internal-wf').properties.some(p => p.name === 'trigenys:no-advisory-source'));
  delete inv.components[3].noAdvisorySource;
  assert.throws(() => validateInventory(inv), /noAdvisorySource/);
});

test('transport failure is reported as ERROR, never as clean', async () => {
  const r = await collectAdvisories(inventory(), fakeTransport({ failOsv: true, failNvd: true }), { nvd: true });
  assert.deepEqual(r.coverage, { 'tuf-js': 'ERROR', sqlite: 'ERROR', checkout: 'ERROR' });
  const w = evaluateWatch(inventory(), triage(), r, { asOf: '2026-12-03' });
  assert.equal(w.status, 'INCOMPLETE');
  assert.deepEqual(w.errors, ['checkout', 'sqlite', 'tuf-js']);
});

test('triage drives status and produces findings accepted by the release gate contract', async () => {
  const collected = await collectAdvisories(inventory(), fakeTransport({ nvd: [nvdCve('CVE-2026-0001', 'cpe:2.3:a:sqlite:sqlite:*:*:*:*:*:*:*:*', { versionEndExcluding: '3.51.0' })] }), { nvd: true });
  const untriaged = evaluateWatch(inventory(), triage(), collected, { asOf: '2026-12-03' });
  assert.equal(untriaged.status, 'ACTION_REQUIRED');
  assert.deepEqual(untriaged.actionRequired, ['checkout GHSA-aaaa-bbbb-cccc', 'sqlite CVE-2026-0001']);

  const decided = triage([
    decision({ advisory: 'CVE-2026-0001' }),
    decision({ component: 'checkout', advisory: 'GHSA-aaaa-bbbb-cccc', status: 'NOT_AFFECTED', evidenceReference: 'review#1', expiresOn: '2027-06-30' }),
    decision({ component: 'tuf-js', advisory: 'GHSA-gone', status: 'FIXED', evidenceReference: 'pr#2', expiresOn: undefined }),
  ]);
  const w = evaluateWatch(inventory(), decided, collected, { asOf: '2026-12-03' });
  assert.equal(w.status, 'CLEAR');
  assert.deepEqual(w.staleDecisions, ['tuf-js GHSA-gone']);
  const byId = Object.fromEntries(w.findings.map(f => [f.id, f]));
  assert.deepEqual(byId['sqlite:CVE-2026-0001'], { id: 'sqlite:CVE-2026-0001', severity: 'HIGH', status: 'ACCEPTED', source: 'NVD', decision: 'ACCEPTED', owner: 'security owner', reason: 'reviewed', expiresOn: '2027-01-31' });
  assert.equal(byId['checkout:GHSA-aaaa-bbbb-cccc'].status, 'RESOLVED');
  assert.equal(byId['checkout:GHSA-aaaa-bbbb-cccc'].retestReference, 'review#1');

  const expired = evaluateWatch(inventory(), decided, collected, { asOf: '2027-02-01' });
  assert.equal(expired.status, 'ACTION_REQUIRED');
  assert.deepEqual(expired.actionRequired, ['sqlite CVE-2026-0001']);
});

test('decisions match advisory aliases and unknown severity counts as blocking HIGH', async () => {
  const t = fakeTransport({ osv: [[{ id: 'GHSA-x' }], []], vulns: { 'GHSA-x': { aliases: ['CVE-2026-9'] } } });
  const collected = await collectAdvisories(inventory(), t);
  assert.equal(collected.advisories[0].severity, 'UNKNOWN');
  const open = evaluateWatch(inventory(), triage(), collected, { asOf: '2026-12-03' });
  assert.equal(open.findings[0].severity, 'HIGH');
  assert.equal(open.status, 'INCOMPLETE'); // sqlite has no OSV coverage without --nvd
  assert.deepEqual(open.notCovered, ['sqlite']);
  const viaAlias = evaluateWatch(inventory(), triage([decision({ component: 'tuf-js', advisory: 'CVE-2026-9', status: 'FIXED', evidenceReference: 'pr#3', expiresOn: undefined })]), collected, { asOf: '2026-12-03' });
  assert.equal(viaAlias.findings[0].status, 'RESOLVED');
});

test('undeclared or re-pinned workflow actions are detected', () => {
  const wf = `jobs:\n  a:\n    steps:\n      - uses: actions/checkout@${SHA}\n      - uses: actions/setup-node@${'1'.repeat(40)} # v4\n      - uses: owner/repo/path/to/action@${'2'.repeat(40)}\n      - uses: ./local-action\n      - uses: docker://alpine:3\n`;
  assert.deepEqual(undeclaredActions(inventory(), [wf]), [`actions/setup-node@${'1'.repeat(40)}`, `owner/repo@${'2'.repeat(40)}`]);
  assert.deepEqual(undeclaredActions(inventory(), [`- uses: actions/checkout@${SHA}`]), []);
});

test('CLI sbom is idempotent and invalid input fails closed without echoing content', () => {
  const dir = mkdtempSync(join(tmpdir(), 'component-watch-'));
  try {
    const inv = join(dir, 'inv.json'), out = join(dir, 'sbom.json'), cli = new URL('../security-assurance/component-watch.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
    writeFileSync(inv, JSON.stringify(inventory()));
    const first = spawnSync(process.execPath, [cli, 'sbom', inv, out], { encoding: 'utf8' });
    assert.equal(first.status, 0); assert.match(first.stdout, /"written":true/);
    const bytes = readFileSync(out, 'utf8');
    const second = spawnSync(process.execPath, [cli, 'sbom', inv, out], { encoding: 'utf8' });
    assert.match(second.stdout, /"written":false/);
    assert.equal(readFileSync(out, 'utf8'), bytes);
    writeFileSync(inv, '{"schemaVersion":1,"scope":"x","components":[{"id":"BAD","secret":"s3cr3t"}]}');
    const bad = spawnSync(process.execPath, [cli, 'sbom', inv, join(dir, 'other.json')], { encoding: 'utf8' });
    assert.equal(bad.status, 1);
    assert.doesNotMatch(bad.stderr, /s3cr3t/);
    assert.equal(spawnSync(process.execPath, [cli, 'nope'], { encoding: 'utf8' }).status, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('CVSS v3 base scores follow the specification and drive OSV severity', () => {
  assert.equal(cvss3BaseScore('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H'), 9.8);
  assert.equal(cvss3BaseScore('CVSS:3.1/AV:L/AC:L/PR:N/UI:R/S:U/C:H/I:H/A:H'), 7.8);
  assert.equal(cvss3BaseScore('CVSS:3.1/AV:N/AC:L/PR:N/UI:R/S:C/C:L/I:L/A:N'), 6.1);
  assert.equal(cvss3BaseScore('CVSS:3.0/AV:L/AC:L/PR:L/UI:N/S:U/C:L/I:N/A:H'), 6.1);
  assert.equal(cvss3BaseScore('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:N'), 0);
  assert.equal(cvss3BaseScore('CVSS:3.1/AV:N/AC:L'), null);
  assert.equal(cvss3BaseScore('CVSS:4.0/AV:N'), null);
  const vector = score => ({ severity: [{ type: 'CVSS_V3', score }] });
  assert.equal(osvSeverity(vector('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H')), 'CRITICAL');
  // The highest of several vectors is kept (conservative).
  assert.equal(osvSeverity({ severity: [...vector('CVSS:3.1/AV:L/AC:H/PR:L/UI:N/S:U/C:L/I:N/A:N').severity, ...vector('CVSS:3.1/AV:L/AC:L/PR:N/UI:R/S:U/C:H/I:H/A:H').severity] }), 'HIGH');
  // Distribution priority wins: it reflects the packaged build.
  assert.equal(osvSeverity({ severity: [...vector('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H').severity, { type: 'Ubuntu', score: 'medium' }] }), 'MEDIUM');
  assert.equal(osvSeverity({ severity: [{ type: 'Ubuntu', score: 'negligible' }] }), 'INFO');
  assert.equal(osvSeverity({ severity: [{ type: 'Ubuntu', score: 'untriaged' }, { type: 'CVSS_V4', score: 'CVSS:4.0/AV:N' }] }), 'UNKNOWN');
});

test('installed versions are verified against the inventory and drift fails closed', () => {
  const inv = validateInventory(inventory());
  assert.deepEqual(verifyInstalled(inv, [{ id: 'sqlite', version: '3.50.4' }]), { verified: 1, drift: [] });
  assert.deepEqual(verifyInstalled(inv, [{ id: 'sqlite', version: '3.45.1' }, { id: 'ghost', version: '1' }]).drift,
    [{ id: 'sqlite', declared: '3.50.4', observed: '3.45.1' }, { id: 'ghost', declared: null, observed: '1' }]);
  assert.throws(() => verifyInstalled(inv, []), /observed/);
  assert.throws(() => verifyInstalled(inv, [{ id: 'sqlite', version: ' ' }]), /id and version/);
  const dir = mkdtempSync(join(tmpdir(), 'component-watch-'));
  try {
    const file = join(dir, 'inv.json'), cli = new URL('../security-assurance/component-watch.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
    writeFileSync(file, JSON.stringify(inventory()));
    const ok = spawnSync(process.execPath, [cli, 'verify', file, 'sqlite=3.50.4', 'tuf-js=6.0.3'], { encoding: 'utf8' });
    assert.equal(ok.status, 0); assert.match(ok.stdout, /"verified":2/);
    const drift = spawnSync(process.execPath, [cli, 'verify', file, 'sqlite=3.45.1'], { encoding: 'utf8' });
    assert.equal(drift.status, 2); assert.match(drift.stdout, /"observed":"3.45.1"/);
    assert.equal(spawnSync(process.execPath, [cli, 'verify', file, 'sqlite='], { encoding: 'utf8' }).status, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
