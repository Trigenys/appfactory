import {readFileSync} from "node:fs";
import {analyze} from "./usage.mjs";
const args=process.argv.slice(2);
try {
  const file=args.shift();
  if(!file)throw Error("Usage: node scripts/finops/report.mjs INPUT.csv [--visibility SNAPSHOT.json] [--include-names]");
  let snapshot={repositories:{},as_of:null},redact=true;
  while(args.length){const arg=args.shift();if(arg==="--visibility"){const path=args.shift();if(!path)throw Error("missing snapshot");snapshot=JSON.parse(readFileSync(path,"utf8"));}else if(arg==="--include-names")redact=false;else throw Error("unknown argument");}
  if(!snapshot||typeof snapshot.repositories!=="object"||snapshot.repositories===null)throw Error("invalid snapshot");
  const report=analyze(readFileSync(file,"utf8"),{visibility:snapshot.repositories,asOf:snapshot.as_of,redact});
  process.stdout.write(JSON.stringify(report,null,2)+"\n");
} catch(e){process.stderr.write("FinOps report failed: "+(e.code?"file access error":e.message)+"\n");process.exitCode=1;}
