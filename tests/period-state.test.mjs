import assert from 'node:assert/strict';
import {test} from 'node:test';
import {periodSpec, validateRange, publicationRange} from '../chrome/schedule.mjs';
import {identity, queryKey} from '../chrome/identity.mjs';
import {accounts, changeAuthor, packed} from '../chrome/accounts.mjs';
import {buildState, classify} from '../chrome/core.mjs';

const first = {user:'ExampleID111', names:[{given:'Sky',family:'Example'}], units:['Cloud College'],owner:''};
const rolling = {from:'2020-01-01',to:'today'};
const fixed = {from:'2024-02-29',to:'2024-05-01'};
const before = new Date(2026,11,31,23,59,59).getTime();
const after = new Date(2027,0,1,0,0,1).getTime();
const data = papers => ({source:'PubMed', papers, titles:['Other title'], limited:false});

test('legacy author data and explicit default period have the original query key',()=>{
  const legacyKey = JSON.stringify(['ExampleID111',['sky\nexample'],['cloud college'],'']);
  const original = {from:'2025-01-01',to:'nextYear'};
  assert.deepEqual(periodSpec(),original);
  for (const target of [first,{...first,period:original}]) {
    assert.deepEqual(identity(target),first);
    assert.equal(queryKey(target),legacyKey);
    assert.deepEqual(publicationRange(target.period,before),{from:'2025-01-01',to:'2027-12-31'});
    assert.deepEqual(publicationRange(target.period,after),{from:'2025-01-01',to:'2028-12-31'});
  }
  assert.notEqual(queryKey({...first,period:rolling}),legacyKey);
  assert.notEqual(queryKey({...first,period:{...rolling,to:'nextYear'}}),queryKey({...first,period:rolling}));
});

test('changing one author’s period schedules only that profile and survives storage round trips',()=>{
  const second = {user:'ExampleID222',names:[{given:'Kit',family:'Sample'}],units:[],period:fixed};
  const added = changeAuthor({target:first},{action:'add',target:second});
  const raw = packed(added.entries);
  const edit = {action:'edit',user:first.user,original:queryKey(first),target:{...first,period:rolling}};
  const change = changeAuthor(raw,edit);
  assert.equal(change.checkUser,first.user);
  const saved = packed(change.entries);
  const [a,b] = accounts(structuredClone(saved));
  assert.deepEqual(a.target.period,rolling);
  assert.deepEqual(b.target.period,fixed);
  assert.deepEqual(b,added.entries[1]);
  assert.throws(()=>changeAuthor(saved,edit));
  assert.equal(changeAuthor(saved,{...edit,original:queryKey(a.target)}).checkUser,null);
});

test('a rolling end uses the local day at collection time without changing the saved query',()=>{
  const target = identity({...first,period:rolling});
  const request = publicationRange(target.period,before);
  assert.deepEqual(request,{from:'2020-01-01',to:'2026-12-31'});
  assert.deepEqual(publicationRange(target.period,after),{from:'2020-01-01',to:'2027-01-01'});
  const prior = buildState({},data([]),after,target,request);
  assert.equal(prior.to,'2026-12-31');
  assert.equal(prior.end,2026);
  const next = buildState(prior,data([]),after,target);
  assert.equal(next.from,'2020-01-01');
  assert.equal(next.to,'2027-01-01');
  assert.equal(next.end,2027);
  assert.equal(next.queryKey,prior.queryKey);
  assert.deepEqual(target.period,rolling);
});

test('fixed ranges include both endpoints and allow a single valid leap day',()=>{
  for (const spec of [fixed,{from:fixed.from,to:fixed.from}]) {
    assert.deepEqual(validateRange(spec),spec);
    assert.deepEqual(periodSpec(spec),spec);
    for (const now of [before,after]) assert.deepEqual(publicationRange(spec,now),spec);
  }
  const snapshot = buildState({},data([]),after,{...first,period:fixed});
  assert.equal(snapshot.from,fixed.from);
  assert.equal(snapshot.to,fixed.to);
  assert.deepEqual([snapshot.start,snapshot.end],[2024,2024]);
});

test('reject blank, inverted, impossible or unresolved publication dates',()=>{
  for (const period of [null,{}, {from:'',to:fixed.to},{from:fixed.from,to:''},
    {from:fixed.to,to:fixed.from},{from:'2023-02-29',to:fixed.to},{...fixed,to:'2024-04-31'}]) {
    assert.throws(()=>validateRange(period));
    assert.throws(()=>periodSpec(period));
    assert.throws(()=>publicationRange(period,after));
    assert.throws(()=>identity({...first,period}));
  }
  assert.throws(()=>validateRange(rolling));
  assert.throws(()=>periodSpec({from:'',to:'today'}));
  assert.throws(()=>publicationRange({from:'2027-01-01',to:'today'},before));
  assert.throws(()=>publicationRange({from:'2028-01-01',to:'nextYear'},before));
});

test('narrowing dates removes out-of-range records while retaining ignore decisions and first sighting',()=>{
  const wide = {...first,period:rolling};
  const narrow = {...first,period:fixed};
  const papers = ['2021-03-05','2022-01-01',fixed.from,fixed.to].map((pubdate,i)=>({
    pmid:String(i+1), title:'Fictional field notes '+i, pubdate, authors:['Sky Example'], affiliations:first.units
  }));
  const old = buildState({},data(papers),before,wide);
  old.ignored=['2','3'];
  const inRange = data(papers.slice(2));
  assert.throws(()=>buildState(old,inRange,after,wide),/PubMed/);
  const refreshed = buildState(old,inRange,after,narrow);
  assert.equal(refreshed.source_count,2);
  assert.deepEqual(refreshed.records.map(p=>p.pmid).sort(),['3','4']);
  assert.ok(refreshed.records.every(p=>!p.stale && p.first_seen===old.checked_at));
  assert.deepEqual(refreshed.ignored,['2','3']);
  assert.deepEqual(classify(refreshed).ignored.map(p=>p.pmid),['3']);
  assert.deepEqual(classify(refreshed).pending.map(p=>p.pmid),['4']);
  const widened = buildState(refreshed,data(papers),after+1000,wide);
  assert.deepEqual(classify(widened).ignored.map(p=>p.pmid).sort(),['2','3']);
});
