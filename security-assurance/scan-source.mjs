#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, statSync, lstatSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, relative, isAbsolute, join, basename } from 'node:path';
import { secretResult, dependencyResult, summarizeDependencies, sourceGate } from './scanner-results.mjs';
import { runSast, bomSummary } from './sast-sbom.mjs';
const lock=JSON.parse(readFileSync(new URL('./scanner-lock.json',import.meta.url),'utf8'));
const [rootArg,binArg,outArg,onlineArg,extendedArg='false',bomArg]=process.argv.slice(2);
const safeEnv={...process.env,HOME:process.env.HOME};
delete safeEnv.GITHUB_TOKEN; delete safeEnv.GH_TOKEN; delete safeEnv.ACTIONS_RUNTIME_TOKEN; delete safeEnv.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
delete safeEnv.GITLEAKS_CONFIG; delete safeEnv.GITLEAKS_CONFIG_TOML;
function git(root,args) {
  const r=spawnSync('git',['-C',root,...args],{encoding:'utf8',maxBuffer:8*1024*1024,timeout:20000,env:safeEnv,stdio:['ignore','pipe','pipe']});
  if(r.status!==0||r.error) throw Error('git precondition failed');
  return r.stdout;
}
function run(bin,args,root) {
  const r=spawnSync(bin,args,{cwd:root,env:safeEnv,stdio:'ignore',timeout:180000});
  return r.error||r.signal||r.status===null?-1:r.status;
}
function parse(path) {
  try {if(statSync(path).size>32*1024*1024)return null;return JSON.parse(readFileSync(path,'utf8'));}catch{return null}
}
function within(root,file) {const p=relative(root,realpathSync(file));return p!==''&&!p.startsWith('..')&&!isAbsolute(p)}
let tmp;
try {
  if(!rootArg||!binArg||!outArg||!['true','false'].includes(onlineArg)||!['true','false'].includes(extendedArg)||(bomArg&&extendedArg!=='true'))throw Error('arguments required');
  const root=realpathSync(rootArg), bin=realpathSync(binArg), out=resolve(outArg);
  if(resolve(git(root,['rev-parse','--show-toplevel']).trim())!==root||
    git(root,['rev-parse','--is-shallow-repository']).trim()!=='false'||
    git(root,['status','--porcelain','--untracked-files=all']).trim())throw Error('clean full checkout required');
  const rev=git(root,['rev-parse','HEAD']).trim();
  if(!/^[a-f0-9]{40}$/.test(rev))throw Error('invalid revision');
  tmp=mkdtempSync(join(tmpdir(),'appfactory-scan-'));
  const config=join(tmp,'gitleaks.toml'), ignore=join(tmp,'.gitleaksignore'), secretFile=join(tmp,'secrets.json'), osvConfig=join(tmp,'osv.toml');
  const privacyMode=process.env.APPFACTORY_PRIVACY_SCAN??"false";
  if(!["true","false"].includes(privacyMode))throw Error("invalid privacy scan mode");
  const privacyRules="[[rules]]\nid = \"cameroon-international-phone\"\ndescription = \"Potential Cameroon personal telephone number\"\nregex = '''(?:^|[^0-9])(?:\\+237|00237|237)[ .-]*6(?:[ .-]*[0-9]){8}(?:[^0-9]|$)'''\n";
  writeFileSync(config,"[extend]\nuseDefault = true\n"+(privacyMode==="true"?privacyRules:""),{mode:0o600});
  writeFileSync(ignore,'',{mode:0o600});writeFileSync(osvConfig,'# no consumer suppressions\n',{mode:0o600});
  const secExit=run(join(bin,'gitleaks'),['git','--log-opts=HEAD','--config',config,'--gitleaks-ignore-path',ignore,'--ignore-gitleaks-allow','--redact=100','--exit-code','42','--report-format','json','--report-path',secretFile,root],root);
  const secrets=secretResult(secExit,parse(secretFile));
  const tracked=git(root,['ls-files','-z']).split('\0').filter(Boolean);
  // Phase 1 intentionally covers Node lockfiles only; do not infer other ecosystems are clean.
  const files=tracked.filter(x=>['package-lock.json','npm-shrinkwrap.json','pnpm-lock.yaml','yarn.lock'].includes(basename(x)));
  const unsupported=tracked.filter(x=>['Cargo.lock','go.mod','go.sum','poetry.lock','uv.lock','composer.lock','Gemfile.lock','Pipfile.lock','requirements.txt','gradle.lockfile','packages.lock.json'].includes(basename(x))).length;
  const reports=[];
  let dependencies={status:'NOT_RUN',findings:0,packages:0,lockfiles:files.length};
  if(onlineArg==='true') {
    if(files.length>20) dependencies={status:'ERROR',findings:0,packages:0,lockfiles:files.length};
    else {
      const scans=[];
      for(const [i,file] of files.entries()){
        const absolute=resolve(root,file);
        if(!within(root,absolute)||!lstatSync(absolute).isFile()) {scans.push({status:'ERROR',findings:0,packages:0});continue;}
        const raw=join(tmp,'osv-'+i+'.json');
        const exit=run(join(bin,'osv'),['scan','source','--config',osvConfig,'--all-packages','--format','json','--output-file',raw,'-L',absolute],root);
        const parsed=parse(raw);scans.push(dependencyResult(exit,parsed));reports.push(parsed);
      }
      dependencies=summarizeDependencies(scans);
      if(unsupported>0&&dependencies.status==='CLEAN')dependencies.status='NO_COVERAGE';
    }
  }
  const extended=extendedArg==='true';
  const sast=extended?runSast(root,tracked,tmp,safeEnv):{status:'NOT_RUN',findings:0,files:0};
  const sbom=extended?bomSummary(rev,reports,dependencies.status,bomArg?resolve(bomArg):undefined):{status:'NOT_RUN',components:0};
  const report={schemaVersion:1,revision:rev,generatedAt:new Date().toISOString(),privacyScan:privacyMode==="true"?"ENABLED":"NOT_RUN",scope:'HEAD reachable history and tracked Node lockfiles; not a full product assessment',tools:lock.tools,secrets,dependencies:{...dependencies,unsupportedKnownFiles:unsupported},sast,sbom,container:'NOT_RUN',dast:'NOT_RUN',certification:false,releaseEligible:false};
  writeFileSync(out,JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
  console.log(JSON.stringify({revision:rev,secrets:secrets.status,dependencies:dependencies.status,sourceChecksClean:sourceGate(report),sast:sast.status,sbom:sbom.status,releaseEligible:false}));
  if(!sourceGate(report)||(extended&&(sast.status!=='CLEAN'||sbom.status!=='GENERATED')))process.exitCode=2;
} catch {
  console.error('Source scanner execution or precondition failed. No security conclusion.');
  process.exitCode=1;
} finally { if(tmp)rmSync(tmp,{recursive:true,force:true}); }
