import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { files } from '../scripts/site-build.mjs';
const root = fileURLToPath(new URL('../',import.meta.url));

test('browser QA refuses repository evidence paths before loading optional tooling',()=>{
  const result=spawnSync(process.execPath,['scripts/browser-qa.mjs'],{cwd:root,encoding:'utf8',env:{...process.env,QA_OUTPUT:root,PLAYWRIGHT_MODULE:resolve(root,'not-installed.mjs')}});
  assert.notEqual(result.status,0);
  assert.match(result.stderr,/QA_OUTPUT outside the repository/);
});

test('unfinished-content check includes translation catalogs',()=>{
  const fixture=mkdtempSync(join(tmpdir(),'voxloom-content-check-'));
  try {
    for (const file of [...files,'scripts','i18n']) cpSync(resolve(root,file),resolve(fixture,file),{recursive:true});
    const path=resolve(fixture,'i18n/fr.json');
    writeFileSync(path,JSON.stringify({...JSON.parse(readFileSync(path,'utf8')),unfinished:'PLACEHOLDER'}));
    const result=spawnSync('bash',['scripts/check-placeholders.sh'],{cwd:fixture,encoding:'utf8'});
    assert.equal(result.status,1,result.stdout+result.stderr);
    assert.match(result.stdout,/i18n\/fr\.json/);
  } finally {rmSync(fixture,{recursive:true,force:true});}
});

test('product rename keeps translation extraction valid and has a byte-exact round trip',()=>{
  const fixture = mkdtempSync(join(tmpdir(),'voxloom-rename-'));
  try {
    for (const file of [...files,'scripts','i18n']) cpSync(resolve(root,file),resolve(fixture,file),{recursive:true});
    const names = readdirSync(fixture,{recursive:true,withFileTypes:true}).filter((e)=>e.isFile()).map((e)=>resolve(e.parentPath,e.name));
    const before = new Map(names.map((name)=>[name,readFileSync(name)]));
    const forward = spawnSync('bash',['scripts/rename.sh','Weavevox'],{cwd:fixture,encoding:'utf8'});
    assert.equal(forward.status,0,forward.stderr);
    const status = spawnSync(process.execPath,['scripts/i18n-cli.mjs','status'],{cwd:fixture,encoding:'utf8'});
    assert.equal(status.status,0,status.stderr);
    const reverse = spawnSync('bash',['scripts/rename.sh','Voxloom'],{cwd:fixture,encoding:'utf8',env:{...process.env,OLD:'Weavevox'}});
    assert.equal(reverse.status,0,reverse.stderr);
    for (const [name,bytes] of before) assert.deepEqual(readFileSync(name),bytes,name);
  } finally {rmSync(fixture,{recursive:true,force:true});}
});
