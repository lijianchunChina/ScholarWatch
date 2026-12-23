import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { Script } from 'node:vm';
import { checkAccess, readInTab, receiveProfile } from '../chrome/backup.mjs';
import { profilePage } from '../chrome/identity.mjs';

const { JSDOM } = createRequire(import.meta.url)('jsdom');
const reader = new Script(readFileSync(new URL('../chrome/profile-reader.js', import.meta.url), 'utf8'));
const target = {user: 'Example0001A', names: [{given: 'Aster', family: 'Mistral'}], owner: '雾星'};
const other = {user: 'Example0002B', names: [{given: 'Echo', family: 'Fable'}]};
const sample = {owner: 'Aster Mistral', titles: ['Blue orbits & paper moons'], limited: false};
const row = '<a class="gsc_a_at" href="/citations?user=Example0001A">Blue <i>orbits</i> &amp; paper moons</a>';
const html = '<div id="gsc_prf_in">雾星</div>' + row
  + '<span id="gsc_a_nn">1–1</span><button disabled id="gsc_bpf_more">More</button>';

// In-memory Chrome API simulation. Nothing in the test opens an actual tab.
function harness(t) {
  const previous = globalThis.chrome;
  t.after(() => {
    if (previous) globalThis.chrome = previous;
    else delete globalThis.chrome;
  });
  const env = {listeners: new Set(), removed: [], changed: {}, allowed: true};
  globalThis.chrome = {
    runtime: {id: 'fixture'},
    permissions: {async contains(info) {
      assert.deepEqual(info, {origins: ['https://scholar.google.com/*']});
      return env.allowed;
    }},
    tabs: {
      async create(info) { return env.tab = {id: 22, ...info}; },
      async get(id) { assert.equal(id, env.tab.id); return {...env.tab, ...env.changed}; },
      async remove(id) { env.removed.push(id); },
      onRemoved: {
        addListener(listener) { env.listeners.add(listener); },
        removeListener(listener) { env.listeners.delete(listener); }
      }
    }
  };
  env.reply = (message, sender = {}) => {
    const {url} = env.tab;
    const token = new URL(url).hash.slice('#sw-review-'.length);
    return receiveProfile({token, ...message}, {id: 'fixture', frameId: 0, tab: env.tab, url, ...sender});
  };
  return env;
}

// Only the packaged content script can run. No external scripts or resources are loaded.
async function runReader(url, markup, respond) {
  const page = new JSDOM(markup, {url, runScripts: 'outside-only'});
  const messages = [];
  try {
    page.window.chrome = {runtime: {async sendMessage(message) {
      const copy = structuredClone(message);
      messages.push(copy);
      return respond(copy);
    }}};
    reader.runInContext(page.getInternalVMContext());
    await flush();
    return messages;
  } finally {
    page.window.close();
  }
}

test('Host permission is checked for the one requested origin', async t => {
  const env = harness(t);
  await checkAccess();
  env.allowed = false;
  await assert.rejects(checkAccess(), /scholar\.google\.com/);
  assert.equal(env.tab, undefined);
});

test('Only the exact tab, author, frame and token can satisfy an active request', async t => {
  const env = harness(t);
  const pending = readInTab(1000, target);
  await assert.rejects(readInTab(1000, other), /正在读取/);
  await flush();
  const url = new URL(env.tab.url);
  assert.equal(env.tab.active, false);
  assert.equal(url.origin + url.pathname + url.search, profilePage(target));
  assert.match(url.hash, /^#sw-review-[a-f0-9]{32}$/);
  for (const sender of [
    {id: 'wrong-extension'}, {tab: null}, {tab: {id: 23}}, {frameId: 1},
    {url: profilePage(other) + url.hash}, {url: env.tab.url + '0'},
    {url: env.tab.url.replace('https:', 'http:')}, {url: env.tab.url.replace('pagesize=100', 'pagesize=2')}
  ]) {
    assert.equal(env.reply({verify: true}, sender), false);
    assert.equal(env.reply({data: sample}, sender), false);
  }
  assert.equal(env.reply({verify: true, token: 'expired'}), false);
  assert.equal(env.reply({verify: true}), true);
  assert.equal(env.reply({data: sample}), true);
  assert.deepEqual(await pending, {titles: sample.titles, limited: false});
  assert.deepEqual(env.removed, [22]);
  assert.equal(env.listeners.size, 0);
  assert.equal(env.reply({verify: true}), false);
});

test('The content script ignores ordinary pages and waits for worker verification', async () => {
  const page = profilePage(target);
  const fragment = '#sw-review-' + 'a'.repeat(32);
  for (const url of [page, page + '#sw-review-invalid', page + '&extra=1' + fragment,
    page.replace('scholar.google.com', 'example.invalid') + fragment]) {
    assert.deepEqual(await runReader(url, html, () => true), []);
  }
  const messages = await runReader(page + fragment, html, () => false);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].verify, true);
  assert.equal(messages[0].data, undefined);
});

test('A verified backup reads only titles, handles a cleared fragment, and recognizes an empty list', async t => {
  const env = harness(t);
  for (const [markup, titles] of [
    [html, sample.titles], [html.replace(row, '').replace('1–1', '0–0'), []]
  ]) {
    const reading = readInTab(1000, target);
    await flush();
    const url = profilePage(target);
    env.changed = {url};
    const messages = await runReader(env.tab.url, markup, message => env.reply(message, {url}));
    assert.equal(messages.length, 2);
    assert.equal(messages[0].verify, true);
    assert.deepEqual(messages[1].data, {owner: target.owner, titles, limited: false});
    assert.deepEqual(await reading, {titles, limited: false});
    assert.equal(env.listeners.size, 0);
  }
  assert.deepEqual(env.removed, [22, 22]);
});

test('An unverified article link, challenge or incomplete page produces no title list', async () => {
  const url = profilePage(target) + '#sw-review-' + 'b'.repeat(32);
  for (const markup of [
    html.replace(target.user, other.user), html.replace(/href="[^"]+"/, 'href="#fragment"'),
    html.replace('1–1', '1–4'), html.replace(' disabled', ''), '<h1>Verification required</h1>'
  ]) {
    const messages = await runReader(url, markup, () => true);
    assert.ok(messages[1].error);
    assert.equal(messages[1].data, undefined);
  }
});

test('The worker refuses malformed results or a different author', async t => {
  const env = harness(t);
  for (const changes of [{owner: 'Echo Fable'}, {owner: ''}, {owner: null}, {titles: [' ']},
    {limited: true}, {limited: 'false'}, {titles: Array(101).fill('Example')}]) {
    const reading = readInTab(1000, target);
    await flush();
    env.reply({data: {...sample, ...changes}});
    await assert.rejects(reading, /姓名|题名/);
    assert.equal(env.listeners.size, 0);
  }
});

test('Failed creation, early closure and timeout release the lock and protect user tabs', async t => {
  const env = harness(t);
  const create = chrome.tabs.create;
  chrome.tabs.create = async () => { throw new Error('Simulated creation failure'); };
  await assert.rejects(readInTab(1000, target), /creation failure/);
  chrome.tabs.create = create;
  const reading = readInTab(1000, other);
  await flush();
  assert.equal(env.tab.url.split('#')[0], profilePage(other));
  for (const listener of env.listeners) listener(env.tab.id);
  await assert.rejects(reading, /已关闭/);
  assert.equal(env.listeners.size, 0);
  const prior = env.removed.length;
  for (const changed of [{active: true}, {pinned: true}, {url: 'https://example.invalid/'},
    {pendingUrl: 'https://example.invalid/'}, {url: profilePage(other)}]) {
    env.changed = changed;
    await assert.rejects(readInTab(5, target), /未返回题名/);
    assert.equal(env.removed.length, prior);
    assert.equal(env.listeners.size, 0);
  }
});
