// Fixed, in-memory first-release package for Studio. No path extraction,
// code execution, provider call or authorization is performed here.
const MAX_COMPRESSED = 16 * 1024 * 1024;
const MAX_TAR = 32 * 1024 * 1024;
const MAX_MODULE = 8 * 1024 * 1024;
const MAX_MAP = 16 * 1024 * 1024;
const MAX_ASSET = 5 * 1024 * 1024;
const MAX_ENTRIES = 256;
const BLOCK = 512;
const fail = (): never => { throw Error("STUDIO_RELEASE_PACKAGE_INVALID"); };
const check = (v: unknown) => { if (!v) fail(); };
const zero = (b: Uint8Array) => b.every(x => x === 0);
const text = (b: Uint8Array) => new TextDecoder("utf-8", {fatal:true}).decode(b);
function field(b:Uint8Array): string {
  const end=b.indexOf(0);
  if(end<0)return text(b);
  check(zero(b.subarray(end)));
  return text(b.subarray(0,end));
}
function octal(b:Uint8Array):number {
  const raw=text(b).replace(/[\x00 ]+$/,"").replace(/^ +/,"");
  check(/^[0-7]+$/.test(raw));
  const n=Number.parseInt(raw,8);
  check(Number.isSafeInteger(n)&&n>=0);
  return n;
}
const DIRECTORIES = new Set(["worker","apps/web/dist","apps/web/dist/assets"]);
// Admitted when present, never required: earlier qualified archives do not contain it.
const OPTIONAL_DIRECTORIES = new Set(["apps/web/dist/brand-logos"]);
const ASSET = /^apps\/web\/dist\/(?:index\.html|favicon\.svg|assets\/[A-Za-z0-9][A-Za-z0-9_.-]*\.(?:js|css|woff2|svg|png|webp|jpg|jpeg|ico)|brand-logos\/[A-Za-z0-9][A-Za-z0-9_.-]*\.(?:svg|png|webp))$/;
export type StudioReleasePackage = {
  module:Uint8Array;
  sourceMap:Uint8Array;
  assets:ReadonlyMap<string,Uint8Array>;
};
async function inflateBounded(compressed:Uint8Array):Promise<Uint8Array>{
  check(compressed.length>0&&compressed.length<=MAX_COMPRESSED);
  const chunks:Uint8Array[]=[];
  let size=0;
  const reader=new Blob([Uint8Array.from(compressed).buffer]).stream()
    .pipeThrough(new DecompressionStream("gzip")).getReader();
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      check(size<=MAX_TAR);
      chunks.push(value);
    }
    const result=new Uint8Array(size);
    let offset=0;
    for(const chunk of chunks){result.set(chunk,offset);offset+=chunk.length;}
    return result;
  }finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
}

/** Parse only the archive format emitted by the reviewed GNU tar/gzip workflow.
 * A new artifact layout needs explicit review; never follow links or extract to disk.
 * The caller must separately authenticate the original artifact and manifest digest.
 */
export async function decodeStudioReleasePackage(compressed:Uint8Array):Promise<StudioReleasePackage>{
  try{
    const tar=await inflateBounded(compressed);
    check(tar.length>=BLOCK*2&&tar.length%BLOCK===0);
    const files=new Map<string,Uint8Array>();
    const seen=new Set<string>();
    let pos=0,ended=false;
    while(pos+BLOCK<=tar.length){
      const header=tar.subarray(pos,pos+BLOCK);
      if(zero(header)){
        check(pos+2*BLOCK<=tar.length&&zero(tar.subarray(pos)));
        ended=true;break;
      }
      check(seen.size<MAX_ENTRIES);
      // GNU tar standard header, no extension records or prefix paths.
      check(text(header.subarray(257,265))==="ustar  \x00");
      const checksum=header.reduce((sum,value,i)=>sum+(i>=148&&i<156?32:value),0);
      check(checksum===octal(header.subarray(148,156)));
      check(zero(header.subarray(157,257))); // no linkname
      const type=header[156];
      check(type===48||type===53);
      const rawName=field(header.subarray(0,100));
      const name=type===53?rawName.replace(/\/$/,""):rawName;
      check(!seen.has(name));
      seen.add(name);
      const size=octal(header.subarray(124,136));
      const start=pos+BLOCK,end=start+size,next=start+Math.ceil(size/BLOCK)*BLOCK;
      check(end<=tar.length&&next<=tar.length&&zero(tar.subarray(end,next)));
      if(type===53){
        check((DIRECTORIES.has(name)||OPTIONAL_DIRECTORIES.has(name))&&size===0&&rawName===name+"/");
      }else{
        const max=name==="worker/index.js"?MAX_MODULE:
          name==="worker/index.js.map"?MAX_MAP:
          name==="worker/README.md"?4096:
          ASSET.test(name)?MAX_ASSET:0;
        check(max>0&&size>0&&size<=max);
        files.set(name,tar.subarray(start,end));
      }
      pos=next;
    }
    check(ended&&[...DIRECTORIES].every(d=>seen.has(d)));
    const module=files.get("worker/index.js");
    const sourceMap=files.get("worker/index.js.map");
    check(module&&sourceMap&&files.has("apps/web/dist/index.html"));
    const assets=new Map<string,Uint8Array>();
    for(const [name,bytes] of files)
      if(name.startsWith("apps/web/dist/"))assets.set(name.slice("apps/web/dist/".length),bytes);
    return {module:module!,sourceMap:sourceMap!,assets};
  }catch{throw Error("STUDIO_RELEASE_PACKAGE_INVALID");}
}
