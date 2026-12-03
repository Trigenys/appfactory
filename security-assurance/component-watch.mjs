#!/usr/bin/env node
// Declared-component vulnerability watch: covers what lockfile and image scans cannot see
// (native libraries bundled in a product, runtimes, CI host packages, pinned GitHub Actions).
// Policy and normalization are pure functions; network access goes through an injected transport.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'];
const BLOCKING = new Set(['CRITICAL', 'HIGH', 'UNKNOWN']);
const DECISIONS = ['NOT_AFFECTED', 'FIXED', 'ACCEPTED', 'UNDER_INVESTIGATION'];
const OSV_PURL_TYPES = new Set(['npm', 'pypi', 'deb', 'apk', 'maven', 'nuget', 'cargo', 'golang', 'gem', 'composer', 'pub', 'hex']);
const MAX_COMPONENTS = 500, MAX_ADVISORIES = 2000;

const obj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = v => typeof v === 'string' && v.trim().length > 0 && v.length <= 512;
const date = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v + 'T00:00:00Z'));
const fail = message => { throw new Error(message); };
const need = (ok, message) => { if (!ok) fail(message); };

export function validateInventory(inv) {
  need(obj(inv) && inv.schemaVersion === 1 && text(inv.scope) && Array.isArray(inv.components), 'inventory: schemaVersion 1, scope and components required');
  need(inv.components.length > 0 && inv.components.length <= MAX_COMPONENTS, 'inventory: 1..500 components');
  const ids = new Set();
  for (const c of inv.components) {
    need(obj(c) && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(c.id ?? '') && !ids.has(c.id), 'inventory: unique lowercase component id required');
    ids.add(c.id);
    need(text(c.name) && text(c.version) && text(c.source), `inventory: ${c.id} needs name, version and source`);
    need(c.purl === undefined || (text(c.purl) && c.purl.startsWith('pkg:')), `inventory: ${c.id} purl must start with pkg:`);
    need(c.cpe === undefined || (text(c.cpe) && /^cpe:2\.3:[aho]:[^:]+:[^:]+:[^:]+/.test(c.cpe)), `inventory: ${c.id} cpe must be CPE 2.3 with a version`);
    need(c.osv === undefined || (obj(c.osv) && text(c.osv.ecosystem) && text(c.osv.name)), `inventory: ${c.id} osv needs ecosystem and name`);
    need(c.noAdvisorySource === undefined || text(c.noAdvisorySource), `inventory: ${c.id} noAdvisorySource must be a justification`);
    need(c.purl || c.cpe || c.osv || c.noAdvisorySource, `inventory: ${c.id} needs purl, cpe or osv coordinates, or a noAdvisorySource justification`);
    need(c.pin === undefined || /^[0-9a-f]{40}$/.test(c.pin), `inventory: ${c.id} pin must be a full commit SHA`);
  }
  return inv;
}

export function validateTriage(triage) {
  need(obj(triage) && triage.schemaVersion === 1 && Array.isArray(triage.decisions), 'triage: schemaVersion 1 and decisions required');
  const seen = new Set();
  for (const d of triage.decisions) {
    need(obj(d) && text(d.component) && text(d.advisory), 'triage: component and advisory required');
    const key = d.component + ' ' + d.advisory;
    need(!seen.has(key), `triage: duplicate decision ${key}`);
    seen.add(key);
    need(DECISIONS.includes(d.status) && text(d.owner) && date(d.reviewedOn) && text(d.justification), `triage: ${key} needs status, owner, reviewedOn and justification`);
    if (d.status === 'FIXED' || d.status === 'NOT_AFFECTED') need(text(d.evidenceReference), `triage: ${key} needs evidenceReference`);
    if (d.status !== 'FIXED') need(date(d.expiresOn), `triage: ${key} needs expiresOn`);
  }
  return triage;
}

const canonical = v => Array.isArray(v) ? '[' + v.map(canonical).join(',') + ']'
  : obj(v) ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}' : JSON.stringify(v);

// Deterministic CycloneDX 1.5: same inventory, same bytes (no timestamp, serial derived from content).
export function toCycloneDX(inv) {
  validateInventory(inv);
  const h = createHash('sha256').update(canonical(inv)).digest('hex');
  const serial = `urn:uuid:${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
  const components = [...inv.components].sort((a, b) => a.id.localeCompare(b.id)).map(c => ({
    type: ['runtime', 'os-package', 'action'].includes(c.kind) ? 'application' : 'library',
    'bom-ref': c.id, name: c.name, version: c.version,
    ...(c.purl ? { purl: c.purl } : {}), ...(c.cpe ? { cpe: c.cpe } : {}),
    properties: [
      { name: 'trigenys:source', value: c.source },
      ...(c.kind ? [{ name: 'trigenys:kind', value: c.kind }] : []),
      ...(c.pin ? [{ name: 'trigenys:pin', value: c.pin }] : []),
      ...(c.noAdvisorySource ? [{ name: 'trigenys:no-advisory-source', value: c.noAdvisorySource }] : []),
    ],
  }));
  return { bomFormat: 'CycloneDX', specVersion: '1.5', serialNumber: serial, version: 1,
    metadata: { component: { type: 'application', 'bom-ref': 'scope', name: inv.scope } }, components };
}

function osvQuery(c) {
  if (c.osv) return { package: { ecosystem: c.osv.ecosystem, name: c.osv.name }, version: c.osv.version ?? c.version };
  const type = c.purl?.slice(4).split('/')[0];
  return OSV_PURL_TYPES.has(type) ? { package: { purl: c.purl } } : null;
}

export function osvSeverity(vuln) {
  const s = String(vuln?.database_specific?.severity ?? '').toUpperCase();
  if (s === 'MODERATE') return 'MEDIUM';
  if (SEVERITIES.includes(s)) return s;
  const eco = (vuln?.affected ?? []).map(a => String(a?.ecosystem_specific?.severity ?? '').toUpperCase()).find(x => SEVERITIES.includes(x) || x === 'MODERATE');
  if (eco) return eco === 'MODERATE' ? 'MEDIUM' : eco;
  const scores = Array.isArray(vuln?.severity) ? vuln.severity : [];
  // Distribution priority reflects the packaged build (backports, build flags), so it wins over upstream CVSS.
  const distro = scores.find(x => x?.type === 'Ubuntu' && UBUNTU_PRIORITY[String(x.score).toLowerCase()]);
  if (distro) return UBUNTU_PRIORITY[String(distro.score).toLowerCase()];
  const v3 = scores.filter(x => x?.type === 'CVSS_V3').map(x => cvss3BaseScore(x.score)).filter(x => x !== null);
  return v3.length ? cvssSeverity(Math.max(...v3)) : 'UNKNOWN';
}

const UBUNTU_PRIORITY = { critical: 'CRITICAL', high: 'HIGH', medium: 'MEDIUM', low: 'LOW', negligible: 'INFO' };
const CVSS3 = { AV: { N: 0.85, A: 0.62, L: 0.55, P: 0.2 }, AC: { L: 0.77, H: 0.44 }, UI: { N: 0.85, R: 0.62 }, CIA: { H: 0.56, L: 0.22, N: 0 } };
const roundUp1 = x => { const i = Math.round(x * 100000); return i % 10000 === 0 ? i / 100000 : (Math.floor(i / 10000) + 1) / 10; };
// CVSS v3.0/v3.1 base score from a vector string; null when the vector is incomplete or malformed.
export function cvss3BaseScore(vector) {
  const m = /^CVSS:3\.[01]\/(.+)$/.exec(String(vector ?? ''));
  if (!m) return null;
  const v = Object.fromEntries(m[1].split('/').map(p => p.split(':')));
  const scopeChanged = v.S === 'C';
  const pr = { N: 0.85, L: scopeChanged ? 0.68 : 0.62, H: scopeChanged ? 0.5 : 0.27 }[v.PR];
  const [av, ac, ui, c, i, a] = [CVSS3.AV[v.AV], CVSS3.AC[v.AC], CVSS3.UI[v.UI], CVSS3.CIA[v.C], CVSS3.CIA[v.I], CVSS3.CIA[v.A]];
  if ([av, ac, ui, c, i, a, pr].some(x => x === undefined) || !['U', 'C'].includes(v.S)) return null;
  const iss = 1 - (1 - c) * (1 - i) * (1 - a);
  const impact = scopeChanged ? 7.52 * (iss - 0.029) - 3.25 * (iss - 0.02) ** 15 : 6.42 * iss;
  if (impact <= 0) return 0;
  const exploitability = 8.22 * av * ac * pr * ui;
  return roundUp1(Math.min((scopeChanged ? 1.08 : 1) * (impact + exploitability), 10));
}
const cvssSeverity = s => s >= 9 ? 'CRITICAL' : s >= 7 ? 'HIGH' : s >= 4 ? 'MEDIUM' : s > 0 ? 'LOW' : 'INFO';

// Drift guard for installed components: observed versions must equal the declared ones.
export function verifyInstalled(inv, observed) {
  need(Array.isArray(observed) && observed.length > 0 && observed.length <= MAX_COMPONENTS, 'observed versions required');
  const byId = new Map(inv.components.map(c => [c.id, c]));
  const drift = [];
  for (const { id, version } of observed) {
    need(text(id) && text(version), 'observed entries need id and version');
    const c = byId.get(id);
    if (!c) drift.push({ id, declared: null, observed: version });
    else if (c.version !== version) drift.push({ id, declared: c.version, observed: version });
  }
  return { verified: observed.length - drift.length, drift };
}

const versionKey = v => String(v).split(/[.\-+_~]/).map(x => /^\d+$/.test(x) ? Number(x) : x);
export function compareVersions(a, b) {
  const x = versionKey(a), y = versionKey(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const p = x[i] ?? 0, q = y[i] ?? 0;
    if (p === q) continue;
    if (typeof p === 'number' && typeof q === 'number') return p < q ? -1 : 1;
    return String(p) < String(q) ? -1 : 1;
  }
  return 0;
}

// NVD virtualMatchString is broad (it also returns CVEs where the product is only a platform);
// keep a CVE only when a vulnerable cpeMatch for the same vendor:product covers this version.
export function nvdMatches(cve, cpe) {
  const parts = cpe.split(':'), prefix = parts.slice(0, 5).join(':'), version = parts[5];
  const matches = (cve?.configurations ?? []).flatMap(cf => cf?.nodes ?? []).flatMap(n => n?.cpeMatch ?? []);
  return matches.some(m => {
    if (!m?.vulnerable || typeof m.criteria !== 'string') return false;
    const c = m.criteria.split(':');
    if (c.slice(0, 5).join(':') !== prefix) return false;
    if (c[5] !== '*' && c[5] !== '-') return compareVersions(c[5], version) === 0;
    if (m.versionStartIncluding && compareVersions(version, m.versionStartIncluding) < 0) return false;
    if (m.versionStartExcluding && compareVersions(version, m.versionStartExcluding) <= 0) return false;
    if (m.versionEndIncluding && compareVersions(version, m.versionEndIncluding) > 0) return false;
    if (m.versionEndExcluding && compareVersions(version, m.versionEndExcluding) >= 0) return false;
    return true;
  });
}

export function nvdSeverity(cve) {
  const m = cve?.metrics ?? {};
  for (const k of ['cvssMetricV40', 'cvssMetricV31', 'cvssMetricV30']) {
    const s = String(m[k]?.[0]?.cvssData?.baseSeverity ?? '').toUpperCase();
    if (SEVERITIES.includes(s)) return s;
  }
  const v2 = String(m.cvssMetricV2?.[0]?.baseSeverity ?? '').toUpperCase();
  return SEVERITIES.includes(v2) ? v2 : 'UNKNOWN';
}

// transport: { postJson(url, body), getJson(url) } -> parsed JSON; throws on any failure.
export async function collectAdvisories(inv, transport, { nvd = false } = {}) {
  validateInventory(inv);
  const coverage = {}, advisories = [];
  const osv = inv.components.map(c => [c, osvQuery(c)]).filter(([, q]) => q);
  // An explicit, justified exception (e.g. an internal reusable workflow) is reported, not silently clean.
  for (const c of inv.components) coverage[c.id] = c.noAdvisorySource && !osvQuery(c) && !c.cpe ? 'DECLARED_NONE' : 'NOT_COVERED';
  if (osv.length) {
    try {
      const batch = await transport.postJson('https://api.osv.dev/v1/querybatch', { queries: osv.map(([, q]) => q) });
      need(Array.isArray(batch?.results) && batch.results.length === osv.length, 'osv: malformed batch response');
      const ids = new Map();
      osv.forEach(([c], i) => { coverage[c.id] = 'OSV'; for (const v of batch.results[i]?.vulns ?? []) (ids.get(v.id) ?? ids.set(v.id, []).get(v.id)).push(c.id); });
      need(ids.size <= MAX_ADVISORIES, 'osv: too many advisories');
      for (const [id, comps] of ids) {
        need(/^[A-Za-z0-9._:-]{1,80}$/.test(id), 'osv: unexpected advisory id');
        const vuln = await transport.getJson('https://api.osv.dev/v1/vulns/' + encodeURIComponent(id));
        for (const component of comps) advisories.push({ component, advisory: id, source: 'OSV', severity: osvSeverity(vuln), aliases: (vuln?.aliases ?? []).filter(text).slice(0, 20) });
      }
    } catch { for (const [c] of osv) coverage[c.id] = 'ERROR'; }
  }
  if (nvd) {
    for (const c of inv.components.filter(x => x.cpe && coverage[x.id] === 'NOT_COVERED')) {
      try {
        const res = await transport.getJson('https://services.nvd.nist.gov/rest/json/cves/2.0?noRejected&virtualMatchString=' + encodeURIComponent(c.cpe));
        need(Array.isArray(res?.vulnerabilities), 'nvd: malformed response');
        need((res.totalResults ?? 0) <= res.vulnerabilities.length, 'nvd: paginated response not supported');
        coverage[c.id] = 'NVD';
        for (const { cve } of res.vulnerabilities) {
          if (!/^CVE-\d{4}-\d{4,}$/.test(cve?.id ?? '') || !nvdMatches(cve, c.cpe)) continue;
          advisories.push({ component: c.id, advisory: cve.id, source: 'NVD', severity: nvdSeverity(cve), aliases: [] });
        }
      } catch { coverage[c.id] = 'ERROR'; }
    }
  }
  return { coverage, advisories };
}

// Joins advisories with triage decisions. Never infers "clean" from missing or failed coverage.
export function evaluateWatch(inv, triage, collected, { asOf = new Date().toISOString().slice(0, 10), undeclared = [] } = {}) {
  validateInventory(inv); validateTriage(triage);
  need(date(asOf), 'asOf must be YYYY-MM-DD');
  const decisions = new Map(triage.decisions.map(d => [d.component + ' ' + d.advisory, d]));
  const used = new Set(), findings = [], actionRequired = [];
  for (const a of collected.advisories) {
    const key = a.component + ' ' + a.advisory;
    const d = decisions.get(key) ?? a.aliases.map(x => decisions.get(a.component + ' ' + x)).find(Boolean);
    if (d) used.add(d.component + ' ' + d.advisory);
    const expired = d && d.status !== 'FIXED' && d.expiresOn < asOf;
    const severity = SEVERITIES.includes(a.severity) ? a.severity : 'HIGH';
    let status = 'OPEN', extra = {};
    if (d?.status === 'FIXED' || d?.status === 'NOT_AFFECTED') { status = 'RESOLVED'; extra = { retestReference: d.evidenceReference }; }
    else if (d?.status === 'ACCEPTED') { status = 'ACCEPTED'; extra = { owner: d.owner, reason: d.justification, expiresOn: d.expiresOn }; }
    // An unexpired ACCEPTED decision is a recorded human decision; the release gate still blocks HIGH/CRITICAL.
    if ((BLOCKING.has(a.severity) && status === 'OPEN') || expired) actionRequired.push(key);
    findings.push({ id: `${a.component}:${a.advisory}`, severity, status, source: a.source, decision: d?.status ?? 'UNTRIAGED', ...extra });
  }
  const notCovered = Object.entries(collected.coverage).filter(([, v]) => v === 'NOT_COVERED').map(([k]) => k).sort();
  const errors = Object.entries(collected.coverage).filter(([, v]) => v === 'ERROR').map(([k]) => k).sort();
  const staleDecisions = [...decisions.keys()].filter(k => !used.has(k)).sort();
  const status = errors.length || notCovered.length || undeclared.length ? 'INCOMPLETE' : actionRequired.length ? 'ACTION_REQUIRED' : 'CLEAR';
  const count = s => findings.filter(f => f.severity === s).length;
  return { schemaVersion: 1, scope: inv.scope, asOf, status,
    summary: { components: inv.components.length, advisories: findings.length, critical: count('CRITICAL'), high: count('HIGH'), medium: count('MEDIUM'), low: count('LOW'), actionRequired: actionRequired.length },
    coverage: collected.coverage, notCovered, errors, undeclared, staleDecisions, actionRequired: actionRequired.sort(),
    findings: findings.sort((x, y) => x.id.localeCompare(y.id)) };
}

// Drift guard: every SHA-pinned `uses:` in the given workflow texts must be declared with the same pin.
export function undeclaredActions(inv, workflowTexts) {
  const pins = new Set(inv.components.filter(c => c.pin).map(c => c.name + '@' + c.pin));
  const found = new Set();
  for (const t of workflowTexts) for (const m of t.matchAll(/^\s*(?:-\s*)?uses:\s*['"]?([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)(?:\/[^@\s'"]*)?@([0-9a-f]{40})/gm)) found.add(m[1] + '@' + m[2]);
  return [...found].filter(x => !pins.has(x)).sort();
}

const httpTransport = (timeoutMs = 20000) => {
  const headers = { 'user-agent': 'appfactory-component-watch', accept: 'application/json' };
  if (process.env.NVD_API_KEY) headers.apiKey = process.env.NVD_API_KEY;
  const call = async (url, init) => {
    const res = await fetch(url, { ...init, headers: { ...headers, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) fail('http ' + res.status);
    return res.json();
  };
  return { postJson: (url, body) => call(url, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }), getJson: url => call(url, { method: 'GET' }) };
};

const writeIfChanged = (path, data) => {
  const body = JSON.stringify(data, null, 2) + '\n';
  if (existsSync(path) && readFileSync(path, 'utf8') === body) return false;
  writeFileSync(path, body, { mode: 0o600 });
  return true;
};

async function main(argv) {
  const [cmd, ...rest] = argv, flags = new Set(rest.filter(a => a.startsWith('--') && !a.includes('='))), opts = Object.fromEntries(rest.filter(a => a.startsWith('--') && a.includes('=')).map(a => a.slice(2).split(/=(.*)/s).slice(0, 2)));
  const args = rest.filter(a => !a.startsWith('--')), read = p => JSON.parse(readFileSync(p, 'utf8'));
  if (cmd === 'sbom' && args.length === 2) {
    const changed = writeIfChanged(args[1], toCycloneDX(read(args[0])));
    console.log(JSON.stringify({ written: changed }));
    return 0;
  }
  if (cmd === 'check' && args.length === 3) {
    const inv = validateInventory(read(args[0])), triage = validateTriage(read(args[1]));
    const wfDir = opts.workflows;
    const undeclared = wfDir ? undeclaredActions(inv, readdirSync(wfDir).filter(f => /\.ya?ml$/.test(f)).map(f => readFileSync(join(wfDir, f), 'utf8'))) : [];
    const collected = await collectAdvisories(inv, httpTransport(), { nvd: flags.has('--nvd') });
    const report = evaluateWatch(inv, triage, collected, { asOf: opts['as-of'], undeclared });
    writeFileSync(args[2], JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
    // Aggregates only on stdout; identifiers stay in the private report file.
    console.log(JSON.stringify({ status: report.status, ...report.summary, notCovered: report.notCovered.length, errors: report.errors.length, undeclared: undeclared.length }));
    return report.status === 'CLEAR' ? 0 : 2;
  }
  if (cmd === 'verify' && args.length >= 2) {
    const observed = args.slice(1).map(a => { const [id, version] = a.split(/=(.*)/s); return { id, version: (version ?? '').trim() }; });
    const result = verifyInstalled(validateInventory(read(args[0])), observed);
    // Component ids and public versions only: no secret material.
    console.log(JSON.stringify(result));
    return result.drift.length ? 2 : 0;
  }
  console.error('Usage: component-watch.mjs sbom INVENTORY OUTPUT | check INVENTORY TRIAGE OUTPUT [--nvd] [--as-of=YYYY-MM-DD] [--workflows=DIR] | verify INVENTORY ID=VERSION...');
  return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, error => {
    console.error('Component watch failed: ' + String(error?.message ?? 'unknown error').slice(0, 200));
    process.exitCode = 1;
  });
}
