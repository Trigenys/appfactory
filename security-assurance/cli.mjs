#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { initialize, assess, evaluateRelease } from './assurance.mjs';
const read = path => JSON.parse(readFileSync(path,'utf8'));
const [cmd,...args]=process.argv.slice(2);
try {
  let result;
  if(cmd==='init'&&args.length===3) {
    const [path,level,scope]=args;
    result=initialize({level:Number(level),scope,initializedOn:new Date().toISOString().slice(0,10)});
    writeFileSync(path,JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600});
    console.log(JSON.stringify({created:true,total:result.requirements.length}));
  } else if(cmd==='report'&&args.length===1) {
    result=assess(read(args[0]));
    console.log(JSON.stringify(result,null,2));
  } else if(cmd==='gate'&&args.length===3) {
    result=evaluateRelease(read(args[0]),read(args[1]),args[2]);
    console.log(JSON.stringify(result,null,2));
    if(!result.eligible) process.exitCode=2;
  } else throw new Error('Usage: cli.mjs init REGISTER LEVEL SCOPE | report REGISTER | gate REGISTER FINDINGS CANDIDATE_SHA');
} catch(error) {
  // Never print untrusted evidence content or raw JSON parser errors.
  console.error('Security assurance input or evidence validation failed.');
  process.exitCode=1;
}
