import {readFileSync} from 'node:fs';
import {compareBillingWindows} from './compare.mjs';
try{
  const args=process.argv.slice(2);
  if(args.length!==3)throw Error('Usage: node scripts/finops/compare-cli.mjs BEFORE.csv AFTER.csv MANIFEST.json');
  const [before,after,manifest]=args.map(x=>readFileSync(x,'utf8'));
  process.stdout.write(JSON.stringify(compareBillingWindows({beforeCsv:before,afterCsv:after,manifest:JSON.parse(manifest)}),null,2)+'\n');
}catch(e){console.error('FinOps comparison failed: '+(e.code?'file access error':e.message));process.exitCode=1;}
