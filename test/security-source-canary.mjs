import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';

const bin=resolve(process.argv[2]??'');
const driver=fileURLToPath(new URL('../security-assurance/scan-source.mjs',import.meta.url));
const root=mkdtempSync(join(tmpdir(),'source-scan-canary-'));
const repo=join(root,'fixture');
const git=(...args)=>{
  const r=spawnSync('git',args,{cwd:repo,stdio:'ignore',timeout:20000});
  assert.equal(r.status,0,'synthetic Git setup failed');
};
const execute=(filename,online,extended=false,bom,privacy=false)=>{
  const output=join(root,filename);
  const p=spawnSync(process.execPath,[driver,repo,bin,output,String(online),String(extended),...(bom?[bom]:[])],{stdio:'ignore',timeout:600000,env:{...process.env,APPFACTORY_PRIVACY_SCAN:String(privacy)}});
  assert.equal(p.status,2,'expected incomplete or finding-bearing scan');
  return JSON.parse(readFileSync(output,'utf8'));
};
try {
  mkdirSync(repo);
  git('init');git('config','user.name','Scanner Fixture');git('config','user.email','fixture@example.invalid');
  writeFileSync(join(repo,'README.md'),'Synthetic empty dependency fixture\n');
  writeFileSync(join(repo,'fixture.js'),'const answer = 42;\n');
  git('add','.');git('commit','-m','synthetic clean commit');
  const clean=execute('clean.json',true,true);
  assert.equal(clean.sast.status,'CLEAN');
  assert.equal(clean.sbom.status,'NO_COVERAGE');
  assert.equal(clean.secrets.status,'CLEAN');
  assert.equal(clean.dependencies.status,'NO_COVERAGE');
  const phone='237'+'6'+'0'.repeat(8);
  writeFileSync(join(repo,'phone.txt'),'https://wa.me/'+phone+'\n');
  git('add','.');git('commit','-m','synthetic phone fixture');
  const baseline=execute('privacy-disabled.json',false);
  assert.equal(baseline.privacyScan,'NOT_RUN');
  assert.equal(baseline.secrets.status,'CLEAN');
  const privacy=execute('privacy.json',false,false,undefined,true);
  assert.equal(privacy.privacyScan,'ENABLED');
  assert.equal(privacy.secrets.status,'FINDINGS');
  assert.ok(privacy.secrets.findings>0);
  assert.equal(JSON.stringify(privacy).includes(phone),false);
  // A random string with the known token pattern, never an actual issued credential.
  const synthetic='gh'+'p_'+randomBytes(18).toString('hex');
  writeFileSync(join(repo,'fixture.txt'),'token = "'+synthetic+'"\n');
  writeFileSync(join(repo,'package.json'),JSON.stringify({name:'synthetic-scan-fixture',version:'1.0.0',dependencies:{lodash:'4.17.20'}}));
  writeFileSync(join(repo,'package-lock.json'),JSON.stringify({name:'synthetic-scan-fixture',version:'1.0.0',lockfileVersion:3,requires:true,packages:{'':{name:'synthetic-scan-fixture',version:'1.0.0',dependencies:{lodash:'4.17.20'}},'node_modules/lodash':{version:'4.17.20',resolved:'https://registry.npmjs.org/lodash/-/lodash-4.17.20.tgz'}}}));
  writeFileSync(join(repo,'fixture.js'),'eval(input); // nosemgrep\n');
  writeFileSync(join(repo,'.semgrepignore'),'fixture.js\n');
  git('add','.');git('commit','-m','synthetic findings fixture');
  const bomPath=join(root,'fixture.cdx.json');
  const found=execute('findings.json',true,true,bomPath);
  assert.equal(found.sast.status,'FINDINGS');
  assert.equal(found.sbom.status,'GENERATED');
  const bom=JSON.parse(readFileSync(bomPath,'utf8'));
  assert.equal(bom.bomFormat,'CycloneDX');assert.equal(bom.specVersion,'1.5');
  assert.ok(bom.components.some(p=>p.name==='lodash'&&p.version==='4.17.20'));
  assert.equal(JSON.stringify(bom).includes(synthetic),false);
  assert.equal(found.secrets.status,'FINDINGS');
  assert.ok(found.secrets.findings>0);
  assert.equal(found.dependencies.status,'FINDINGS');
  assert.ok(found.dependencies.packages>0&&found.dependencies.findings>0);
  assert.equal(found.releaseEligible,false);
  assert.equal(JSON.stringify(found).includes(synthetic),false);
  console.log('Live binary canary: clean history, no coverage, synthetic secret, vulnerable dependency, Semgrep findings despite consumer suppression, CycloneDX npm inventory, aggregate redaction verified.');
} finally {rmSync(root,{recursive:true,force:true});}
