// Dependency-free offline GitHub Actions usage analysis. Fixed decimal precision; no network.
const SCALE=1000000000000n;
function csvRows(input){
  if(typeof input!=="string")throw new Error("CSV text required");
  const s=input.replace(/^\uFEFF/,"");const rows=[];let row=[],field="",quoted=false,closed=false;
  const cell=()=>{row.push(field);field="";closed=false;};
  const line=()=>{cell();rows.push(row);row=[];};
  for(let i=0;i<s.length;i++){
    const c=s[i];
    if(quoted){if(c==='"'){if(s[i+1]==='"'){field+='"';i++;}else{quoted=false;closed=true;}}else field+=c;continue;}
    if(c===","){cell();continue;}
    if(c==="\r"||c==="\n"){if(c==="\r"&&s[i+1]==="\n")i++;line();continue;}
    if(closed)throw new Error("unexpected text after quoted CSV field");
    if(c==='"'){if(field.length)throw new Error("unexpected quote");quoted=true;continue;}
    field+=c;
  }
  if(quoted)throw new Error("unterminated CSV field");
  if(row.length||field.length||closed)line();
  return rows;
}

function decimal(s){
  if(typeof s!=="string"||!(/^-?\d+(?:\.\d{1,12})?$/.test(s)))throw new Error("invalid or unsupported decimal");
  const neg=s.startsWith("-"),[whole,frac=""]=(neg?s.slice(1):s).split(".");
  return (neg?-1n:1n)*(BigInt(whole)*SCALE+BigInt(frac.padEnd(12,"0")));
}

function render(n){
  const neg=n<0n;if(neg)n=-n;
  const f=(n%SCALE).toString().padStart(12,"0").replace(/0+$/,"");
  return (neg?"-":"")+(n/SCALE).toString()+(f?"."+f:"");
}

function validDate(s){
  if(typeof s!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(s))return false;
  const d=new Date(s+"T00:00:00Z");
  return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===s;
}

function analyze(input,{visibility={},asOf=null,redact=true}={}){
  if(visibility===null||typeof visibility!=="object"||Array.isArray(visibility))throw new Error("invalid visibility map");
  if(Object.keys(visibility).length&&!validDate(asOf))throw new Error("dated visibility snapshot required");
  for(const v of Object.values(visibility))if(!["public","private","internal"].includes(v))throw new Error("invalid visibility");
  const rows=csvRows(input),header=rows.shift()||[];
  const required=["date","product","sku","quantity","unit_type","gross_amount","discount_amount","net_amount","repository","workflow_path","organization"];
  if(new Set(header).size!==header.length||required.some(k=>!header.includes(k)))throw new Error("invalid billing CSV header");
  const index=Object.fromEntries(header.map((k,i)=>[k,i]));
  const groups={sku:new Map(),repository:new Map(),workflow:new Map(),daily:new Map(),visibility:new Map()};
  const aliases=new Map(),wfAliases=new Map(),dates=new Set();
  const total={rows:0,gross:0n,discount:0n,net:0n,delta:0n};
  let ignored=0;
  function account(o,q,g,d,n){o.rows++;o.gross+=g;o.discount+=d;o.net+=n;o.delta+=g-d-n;if("quantity"in o)o.quantity+=q;}
  function add(map,keys,q,g,d,n){
    const key=JSON.stringify(keys);
    if(!map.has(key))map.set(key,{keys,rows:0,quantity:0n,gross:0n,discount:0n,net:0n,delta:0n});
    account(map.get(key),q,g,d,n);
  }
  function alias(map,k,p){if(!map.has(k))map.set(k,p+(map.size+1));return map.get(k);}
  for(const row of rows){
    if(row.length!==header.length)throw new Error("billing CSV row width mismatch");
    const get=k=>row[index[k]];
    if(get("product")!=="actions"){ignored++;continue;}
    const date=get("date"),sku=get("sku"),unit=get("unit_type");
    if(!validDate(date)||!sku||!unit)throw new Error("invalid date or SKU/unit");
    const q=decimal(get("quantity")),g=decimal(get("gross_amount")),d=decimal(get("discount_amount")),n=decimal(get("net_amount"));
    dates.add(date);
    const rawRepo=get("repository")?`${get("organization")}/${get("repository")}`:null;
    const repo=rawRepo?(redact?alias(aliases,rawRepo,"repo-"):rawRepo):"(unattributed)";
    const rawWorkflow=get("workflow_path");
    const workflow=rawWorkflow?(redact?alias(wfAliases,JSON.stringify([rawRepo,rawWorkflow]),"workflow-"):rawWorkflow):"(unattributed)";
    const vis=rawRepo&&Object.hasOwn(visibility,rawRepo)?visibility[rawRepo]:"unknown";
    account(total,q,g,d,n);
    add(groups.sku,[sku,unit],q,g,d,n);
    add(groups.repository,[repo,vis,sku,unit],q,g,d,n);
    add(groups.workflow,[repo,workflow,sku,unit],q,g,d,n);
    add(groups.daily,[date,sku,unit],q,g,d,n);
    add(groups.visibility,[vis,sku,unit],q,g,d,n);
  }
  const convert=o=>Object.fromEntries(Object.entries(o).map(([k,v])=>[k,typeof v==="bigint"?render(v):v]));
  const sortedDates=[...dates].sort();
  return {version:1,scope:"actions",currency:"USD",redacted:redact,visibility_as_of:asOf,
    first_date:sortedDates[0]??null,last_date:sortedDates.at(-1)??null,ignored_rows:ignored,total:convert(total),
    groups:Object.fromEntries(Object.entries(groups).map(([k,m])=>[k,[...m.values()].map(convert)])),
    caveats:["Visibility is a dated snapshot, not historical proof.","Gross, discount and net are distinct; delta=gross-discount-net, not silently corrected.","Quantities are grouped by SKU and unit, never added across units.","Redacted aliases are report-local, not stable across exports. Dates, cost and usage remain sensitive."]};
}
export {csvRows,analyze,decimal,render,validDate};
