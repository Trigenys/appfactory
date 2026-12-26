import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source=readFileSync(new URL('../security-assurance/scan-source.mjs',import.meta.url),'utf8');
const pattern=source.match(/regex = '''([^']+)'''/)[1].replace(/\\\\/g,'\\');
const rule=new RegExp(pattern);
const digits='6'+'0'.repeat(8);
test('international phone formats including WhatsApp links',()=>{
 for(const value of ['+237 '+digits,'00237-'+digits,'https://wa.me/237'+digits,'+237 6 00 00 00 00']) assert.ok(rule.test(value));
});
test('reject incomplete and longer numeric identifiers',()=>{
 for(const value of ['+237600','1237'+digits,'237'+digits+'0','237500000000']) assert.equal(rule.test(value),false);
});
