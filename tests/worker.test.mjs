import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as flush} from 'node:timers/promises';
import {accounts, pending} from '../chrome/accounts.mjs';
import {identity, profileLink, queryKey} from '../chrome/identity.mjs';

const first = identity({user:'TEST00000001', names:[{given:'Ada',family:'Example'}], units:['Fictional College']});
const second = identity({user:'TEST00000002', names:[{given:'Eli',family:'Sample'}], units:['Imaginary Institute']});
const scope = target => ({user:target.user, original:queryKey(target)});
const monday = new Date(2030, 0, 14, 9).getTime();
let instance = 0;

function sample(target) {
  const {given, family} = target.names[0];
  return {data:{source:'PubMed', titles:['Archived example'], limited:false, papers:[
    {pmid:'101', title:'Fictional test paper', authors:[given+' '+family], affiliations:target.units},
    {pmid:'102', title:'Archived example', authors:[], affiliations:[]},
  ]}};
}

// The worker, storage layout and state transitions are real. The reader is offline.
async function boot(t) {
  const env = {now:new Date(2030, 0, 8, 12).getTime(), db:{}, events:{}, calls:[],
    read:sample, reader:false, notices:[], scheduled:[], alarm:null};
  t.mock.method(Date, 'now', () => env.now);
  const network = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected network call'); });
  const event = name => ({addListener(fn) { env.events[name] = fn; }});
  const id = 'test-extension';
  const prev = globalThis.chrome;
  globalThis.chrome = {
    permissions:{async contains() { return true; }},
    storage:{local:{
      async get() { return structuredClone(env.db); },
      async set(values) { Object.assign(env.db, structuredClone(values)); },
    }},
    runtime:{
      id, getURL:path => 'chrome-extension://' + id + '/' + path,
      onInstalled:event('install'), onStartup:event('startup'), onMessage:event('message'),
      async getContexts() { return env.reader ? [{}] : []; },
      async sendMessage({to,op,target,range}) {
        env.lastRange=range;
        assert.equal(to, 'reader');
        assert.equal(op, 'collect');
        assert.equal(env.reader, true);
        env.calls.push(target);
        return env.read(target);
      },
    },
    offscreen:{
      async createDocument() { assert.equal(env.reader,false); env.reader=true; },
      async closeDocument() { env.reader=false; },
    },
    action:{async setBadgeText({text}) { env.badge=text; }, async setBadgeBackgroundColor() {}, async setTitle() {}},
    notifications:{onClicked:event('click'), async create(key,note) { env.notices.push(note); }, async clear() {}},
    alarms:{
      onAlarm:event('alarm'), async get() { return env.alarm; },
      async create(name,{when}) { env.scheduled.push(when); env.alarm={name,scheduledTime:when}; },
      async clear() { env.alarm=null; },
    },
  };
  t.after(() => {
    if (prev === undefined) delete globalThis.chrome;
    else globalThis.chrome = prev;
    assert.equal(network.mock.callCount(), 0);
  });
  env.rows = () => accounts(env.db);
  env.send = async (op, args={}) => {
    const result = await new Promise(resolve => env.events.message({to:'monitor',op,...args},{id},resolve));
    await flush(); // Author saves enqueue a check after replying to the popup.
    return result;
  };
  env.ok = async (...args) => assert.deepEqual(await env.send(...args), {ok:true});
  env.add = target => env.ok('author',{action:'add',target});
  env.fire = async () => {
    const alarm = env.alarm;
    env.now = alarm.scheduledTime;
    env.alarm = null;
    env.events.alarm(alarm);
    await flush();
  };
  await import('../chrome/worker.js?test=' + ++instance);
  await flush();
  return env;
}

test('an unconfigured installation stays offline and unscheduled on every wake', async t => {
  assert.throws(() => identity());
  assert.deepEqual(accounts({}), []);
  const e = await boot(t);
  await e.events.install();
  await e.events.startup();
  await e.ok('settings',{prefs:{enabled:true,day:3,time:'12:30'}});
  e.events.alarm({name:'paper-check'});
  await flush();
  assert.deepEqual(e.rows(), []);
  assert.deepEqual(e.calls, []);
  assert.deepEqual(e.scheduled, []);
  assert.equal(e.notices.length, 0);
  assert.equal(e.reader, false);
});

test('first save checks once, schedules weekly, and prevents duplicate profiles and alerts', async t => {
  const e = await boot(t);
  assert.ok((await e.send('author',{action:'add',target:{...first,user:'bad'}})).error);
  assert.deepEqual(e.calls, []);
  await e.add(first);
  assert.deepEqual(e.calls, [first]);
  assert.equal(e.db.selected, first.user);
  assert.equal(e.rows()[0].snapshot.profile, profileLink(first));
  assert.equal(e.badge, '1');
  assert.equal(e.alarm.scheduledTime, monday);
  assert.ok((await e.send('author',{action:'add',target:first})).error);
  e.alarm = null;
  await e.events.startup();
  assert.equal(e.alarm.scheduledTime, monday);
  await e.fire();
  assert.deepEqual(e.calls, [first, first]);
  assert.equal(e.notices.length, 1);
  assert.equal(e.alarm.scheduledTime, new Date(2030, 0, 21, 9).getTime());
  await e.ok('settings',{prefs:{enabled:false}});
  assert.equal(e.alarm, null);
});

test('changing a query protects existing reviews on failure and refreshes them on retry', async t => {
  const e = await boot(t);
  await e.add(first);
  await e.ok('ignore',{...scope(first),pmid:'101'});
  const saved = structuredClone(e.rows()[0].snapshot);
  const edited = {...first,units:['Another Fictional College']};
  e.read = () => ({error:'offline'});
  await e.ok('author',{action:'edit',...scope(first),target:edited});
  assert.deepEqual(e.calls, [first, edited]);
  assert.deepEqual(e.rows()[0].snapshot,saved);
  assert.match(e.rows()[0].error,/offline/);
  assert.equal(e.reader,false);
  assert.equal(e.alarm.scheduledTime,e.now+30*60000);
  assert.ok((await e.send('restore',{...scope(edited),pmid:'101'})).error);
  e.read=sample;
  await e.fire();
  assert.equal(e.rows()[0].error,'');
  assert.equal(e.rows()[0].snapshot.queryKey,queryKey(edited));
  assert.deepEqual(e.rows()[0].snapshot.ignored,['101']);
  assert.ok((await e.send('restore',{...scope(first),pmid:'101'})).error);
  await e.ok('restore',{...scope(edited),pmid:'101'});
  assert.equal(pending(e.rows()[0]).length,1);
});

test('selection, manual checks and review decisions stay tied to the intended profile', async t => {
  const e = await boot(t);
  await e.add(first);
  await e.ok('ignore',{...scope(first),pmid:'101'});
  await e.add(second);
  assert.equal(e.db.selected, second.user);
  assert.deepEqual(e.rows().map(row=>pending(row).length), [0,1]);
  await e.ok('select',{user:first.user});
  assert.equal(e.db.selected, first.user);
  await e.ok('check',{user:second.user});
  assert.deepEqual(e.calls, [first,second,second]);
  assert.deepEqual(e.rows().map(row=>row.snapshot.ignored), [['101'],[]]);
  await e.ok('author',{action:'remove',...scope(first)});
  assert.deepEqual(e.rows().map(row=>row.target.user), [second.user]);
  assert.equal(e.db.selected, second.user);
  assert.equal(pending(e.rows()[0]).length,1);
});

test('weekly checks move the end date while fixed dates and existing schedule survive edits',async t=>{
  const e=await boot(t);
  await e.add(first);
  assert.deepEqual(e.lastRange,{from:'2025-01-01',to:'2031-12-31'});
  await e.ok('ignore',{...scope(first),pmid:'101'});
  const rolling={...first,period:{from:'2020-01-01',to:'today'}};
  await e.ok('author',{action:'edit',...scope(first),target:rolling});
  assert.deepEqual(e.lastRange,{from:'2020-01-01',to:'2030-01-08'});
  assert.equal(e.db.snapshot.to,e.lastRange.to);
  assert.equal(e.alarm.scheduledTime,monday);
  assert.deepEqual(e.db.snapshot.ignored,['101']);
  await e.fire();
  assert.deepEqual(e.lastRange,{from:'2020-01-01',to:'2030-01-14'});
  const fixed={...first,period:{from:'2022-01-15',to:'2023-12-19'}};
  await e.ok('author',{action:'edit',...scope(rolling),target:fixed});
  assert.deepEqual(e.lastRange,fixed.period);
  await e.fire();
  assert.deepEqual(e.lastRange,fixed.period);
  assert.deepEqual(e.db.snapshot.ignored,['101']);
});
