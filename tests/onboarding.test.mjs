import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {setImmediate as flush} from 'node:timers/promises';
import {identity,profileId,queryKey} from '../chrome/identity.mjs';
import {changeAuthor,packed} from '../chrome/accounts.mjs';
import {classify,buildState} from '../chrome/core.mjs';
const {JSDOM}=createRequire(import.meta.url)('jsdom');
const html=readFileSync(new URL('../chrome/popup.html',import.meta.url),'utf8');

test('a fresh popup stays local until the first valid profile is submitted, then fills in settings',async t=>{
  const {window}=new JSDOM(html,{url:'https://extension.invalid/popup.html'});
  const {document,location,Event}=window;
  const sent=[], state={};
  let notify;
  const chrome={
    runtime:{async sendMessage(message){
      sent.push(message);
      const changed=changeAuthor(state,message);
      Object.assign(state,packed(changed.entries),{selected:changed.selected});
      notify({},'local');
      return {ok:true};
    }},
    storage:{local:{async get(){return structuredClone(state);}},onChanged:{addListener(f){notify=f;}}}
  };
  for(const [name,value] of Object.entries({document,location,Event,chrome})){
    const previous=Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{configurable:true,value});
    t.after(()=>previous?Object.defineProperty(globalThis,name,previous):delete globalThis[name]);
  }
  t.after(()=>window.close());
  const timer=globalThis.setTimeout;
  t.mock.method(globalThis,'setTimeout',(...args)=>timer(...args).unref());
  const get=id=>document.getElementById(id);
  const fill=(e,value)=>{e.value=value;e.dispatchEvent(new Event('input',{bubbles:true}));};
  const fields=id=>Array.from(get(id).querySelectorAll('input'));
  await import('../chrome/popup.mjs');
  await flush();
  assert.ok(!get('intro').hidden && !get('options').hidden && get('results').hidden);
  assert.ok(!get('owner').hasAttribute('href'));
  assert.ok(fields('editor').filter(e=>e.type==='text').every(e=>!e.value));
  assert.equal(get('fromDate').value,'2025-01-01');
  assert.equal(get('endMode').value,'nextYear');
  assert.equal(sent.length,0);
  fill(fields('names')[0],'Sky');
  fill(fields('names')[1],'Example');
  fill(fields('units')[0],'Cloud College');
  fill(get('profile'),'https://example.invalid/citations?user=ExampleID123');
  get('saveAuthor').click();
  assert.ok(!get('validation').hidden);
  assert.equal(sent.length,0);
  fill(get('profile'),'https://scholar.google.com/citations?user=ExampleID123&hl=en');
  get('saveAuthor').click();
  await flush();
  assert.deepEqual(sent,[{to:'monitor',op:'author',action:'add',target:{
    user:'ExampleID123',names:[{given:'Sky',family:'Example'}],units:['Cloud College'],owner:''
  }}]);
  assert.equal(get('owner').textContent,'Sky Example ↗');
  assert.ok(get('intro').hidden && !get('results').hidden);
  get('prefs').click();
  assert.equal(fields('units')[0].value,'Cloud College');
  assert.equal(get('profile').value,'ExampleID123');
  get('moreUnits').click();fill(fields('units')[1],'River School');
  get('saveAuthor').click();
  await flush();
  assert.equal(sent[1].action,'edit');
  assert.deepEqual(state.target.units,['Cloud College','River School']);
  get('changePeriod').click();
  assert.equal(get('paperPeriod').open,true);
  get('since2020').click();
  assert.equal(get('saveAuthor').textContent,'保存并检查');
  get('saveAuthor').click();await flush();
  assert.deepEqual(state.target.period,{from:'2020-01-01',to:'today'});
  assert.equal(get('periodText').textContent,'2020 年至今');
  get('changePeriod').click();
  assert.equal(get('fromDate').value,'2020-01-01');
  assert.equal(get('endMode').value,'today');
  fill(get('fromDate'),'2024-02-29');
  fill(get('endMode'),'fixed');
  assert.ok(!get('fixedEnd').hidden);
  fill(get('toDate'),'2024-02-28');
  get('saveAuthor').click();await flush();
  assert.match(get('validation').textContent,/不能晚于/);
  assert.equal(sent.length,3);
  fill(get('toDate'),'2025-03-06');
  get('saveAuthor').click();await flush();
  assert.deepEqual(state.target.period,{from:'2024-02-29',to:'2025-03-06'});
  get('changePeriod').click();
  assert.equal(get('toDate').value,'2025-03-06');
  get('resetPeriod').click();
  get('saveAuthor').click();await flush();
  assert.equal(state.target.period,undefined);
  assert.equal(get('periodText').textContent,'2025 年初至明年底');
});

test('no fallback author, hidden links or injected query syntax',()=>{
  assert.throws(()=>identity());
  assert.throws(()=>queryKey());
  assert.throws(()=>profileId('https://scholar.google.com.example.invalid/citations?user=ExampleID123'));
  assert.throws(()=>profileId('https://scholar.google.com/citations?user=ExampleID123&user=ExampleID321'));
  assert.throws(()=>identity({user:'ExampleID123',names:[{given:'Sky',family:'Example'}],units:['X" OR "Y']}));
});

test('paper reviews only carry across searches for the same profile',()=>{
  const target=identity({user:'ExampleID123',names:[{given:'Sky',family:'Example'}],units:[]});
  const data={titles:['Example &amp; Title'],source:'PubMed',papers:[
    {title:'Example & Title.',pmid:'123',authors:['Sky Example'],affiliations:[]},
    {title:'A fictional paper',pmid:'456',authors:['Sky Example'],affiliations:[]}
  ]};
  const first=buildState({},data,0,target);
  assert.equal(classify(first).matched.length,1);
  first.ignored=['456'];
  assert.equal(classify(buildState(first,data,1,target)).ignored.length,1);
  const other=buildState(first,data,2,{...target,user:'ExampleID321'});
  assert.equal(classify(other).pending.length,1);
  assert.deepEqual(other.ignored,[]);
});
