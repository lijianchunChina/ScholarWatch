import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {settings, nextWeek} from '../chrome/schedule.mjs';

const root = new URL('../chrome/', import.meta.url);
const read = name => fs.readFileSync(new URL(name,root));
const manifest = JSON.parse(read('manifest.json'));
test('extension entry points and bundled PNG sizes', () => {
  assert.equal(manifest.manifest_version,3);
  assert.equal(manifest.background.type,'module');
  assert.match(read(manifest.background.service_worker).toString(),/offscreen.createDocument/);
  for(const page of [manifest.action.default_popup,'reader.html']){
    const html=read(page).toString();
    for (const [,file] of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
      if (!file.startsWith('https:')) assert.ok(read(file).length);
    }
    assert.doesNotMatch(html,/<script[^>]*src="https?:/);
  }
  for (const [size,name] of Object.entries(manifest.icons)) {
    const png=read(name);
    assert.equal(png.readUInt32BE(16),+size);
    assert.equal(png.readUInt32BE(20),+size);
  }
});
test('permissions restricted to extension functions and three data hosts', () => {
  assert.deepEqual(manifest.permissions.slice().sort(),['alarms','notifications','offscreen','storage']);
  assert.deepEqual(manifest.host_permissions.slice().sort(),['https://eutils.ncbi.nlm.nih.gov/*','https://scholar.google.com/*','https://www.ebi.ac.uk/*']);
  assert.equal(manifest.content_scripts.length,1);
  const [reader] = manifest.content_scripts;
  assert.deepEqual(reader.matches,['https://scholar.google.com/citations?user=*']);
  assert.equal(reader.run_at,'document_start');
  assert.ok(read(reader.js[0]).length);
  assert.equal(manifest.externally_connectable,undefined);
});
test('same weekday before and after due time and end of year',()=>{
  const next = s=>new Date(nextWeek(settings(), new Date(s).getTime()));
  assert.deepEqual(next('2026-12-28T08:59:00'),new Date('2026-12-28T09:00:00'));
  assert.deepEqual(next('2026-12-28T09:00:00'),new Date('2027-01-04T09:00:00'));
  assert.equal(nextWeek(settings({enabled:false})),null);
  assert.throws(()=>settings({time:'25:00'}));
  assert.throws(()=>settings({day:7}));
});
