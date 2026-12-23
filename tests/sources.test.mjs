import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, test } from 'node:test';
import { profilePage } from '../chrome/identity.mjs';
import { fetchAll, parseProfile, parsePubmed } from '../chrome/sources.mjs';

const { JSDOM } = createRequire(import.meta.url)('jsdom');
const dom = new JSDOM('');
const previous = globalThis.DOMParser;
globalThis.DOMParser = dom.window.DOMParser;
after(() => {
  if (previous) globalThis.DOMParser = previous;
  else delete globalThis.DOMParser;
  dom.window.close();
});

// All people, institutions, profile IDs and publications in these tests are fictional.
const target = {
  user: 'Example0001A',
  names: [{given: 'Aster', family: 'Mistral'}, {given: 'Aster-Q', family: 'Moondale'}],
  units: ['Cloudwick Academy', 'Maple & Cinder Observatory'],
  owner: '雾星'
};
const other = {user: 'Example0002B', names: [{given: 'Echo', family: 'Fable'}], units: []};
const row = '<a class="gsc_a_at" href="/citations?user=Example0001A&amp;hl=en">Blue <i>orbits</i> &amp; paper moons</a>';
const profile = '<div id="gsc_prf_in">雾星</div>' + row
  + '<span id="gsc_a_nn">Articles 1&ndash;1</span><button id="gsc_bpf_more" disabled>More</button>';
const empty = profile.replace(row, '<link rel="canonical" href="/citations?user=Example0001A">')
  .replace('1&ndash;1', '0');
const xml = `<?xml version="1.0"?>
<!DOCTYPE PubmedArticleSet PUBLIC "Fixture" "https://example.invalid/fixture.dtd">
<PubmedArticleSet><PubmedArticle><MedlineCitation><PMID>999999971</PMID>
<Article>
  <Journal><Title>Paper Moon Reports</Title><JournalIssue>
    <PubDate><Year>2025</Year><Month>Feb</Month><Day>7</Day></PubDate>
  </JournalIssue></Journal>
  <ArticleTitle>[Blue <i>orbits</i> &amp; paper moons].</ArticleTitle>
  <ELocationID EIdType="doi">10.0000/mock.0001</ELocationID>
  <AuthorList>
    <Author><ForeName>Aster-Q</ForeName><LastName>Moondale</LastName>
      <AffiliationInfo><Affiliation>Cloudwick Academy</Affiliation></AffiliationInfo>
      <AffiliationInfo><Affiliation>Cloudwick Academy</Affiliation></AffiliationInfo></Author>
    <Author><ForeName>Echo</ForeName><LastName>Fable</LastName>
      <AffiliationInfo><Affiliation>Frostlight Institute</Affiliation></AffiliationInfo></Author>
    <Author><CollectiveName>Paper Moon Group</CollectiveName></Author>
  </AuthorList>
  <PublicationTypeList><PublicationType>Journal Article</PublicationType></PublicationTypeList>
</Article></MedlineCitation></PubmedArticle></PubmedArticleSet>`;
const noHits = {esearchresult: {count: '0', idlist: [], warninglist: {outputmessages: ['No items found.']}}};
const backup = {hitCount: 1, resultList: {result: [{
  pmid: '999999972', title: 'Correction to: Blue orbits & paper moons', pubYear: '2025',
  journalInfo: {monthOfPublication: 3, journal: {title: 'Paper Moon Reports'}},
  authorList: {author: [
    {firstName: 'Echo', lastName: 'Fable', authorAffiliationDetailsList: {
      authorAffiliation: [{affiliation: 'Frostlight Institute'}]}},
    {firstName: 'Aster', lastName: 'Mistral', authorAffiliationDetailsList: {
      authorAffiliation: [{affiliation: 'Maple & Cinder Observatory'}]}}
  ]}
}]}};
const reply = (type, body) => new Response(body, {headers: {'Content-Type': type}});
const html = body => reply('text/html', body);

// This mock has no network passthrough. Record unexpected requests for assertions.
function offline(t, fixtures) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (request, options) => {
    const url = new URL(request);
    calls.push({url, options});
    if (url.hostname === 'scholar.google.com') return fixtures.profile();
    if (url.pathname.endsWith('/esearch.fcgi')) return fixtures.search();
    if (url.pathname.endsWith('/efetch.fcgi')) return fixtures.fetch();
    if (url.hostname === 'www.ebi.ac.uk') return fixtures.backup();
    throw new Error('Unexpected request: ' + url);
  });
  return calls;
}

test('A profile must match both the requested ID and a configured name', () => {
  const one = {titles: ['Blue orbits & paper moons'], limited: false};
  assert.deepEqual(parseProfile(profile, target), one);
  assert.deepEqual(parseProfile(profile.replace('雾星', 'Moondale Aster-Q'), target), one);
  assert.deepEqual(parseProfile(profile.replace('雾星', 'Aster Mistral'), {...target, owner: ''}), one);
  for (const invalid of [
    '<h1>Verify your identity</h1>', profile.replace('雾星', 'Echo Fable'),
    profile.replace(target.user, other.user), profile.replace(target.user, target.user + '&amp;user=' + other.user),
    profile.replace('/citations?', 'https://example.invalid/citations?'),
    profile.replace(/href="[^"]+"/, 'href="#fragment"'), profile.replace(row, ''),
    profile.replace('1&ndash;1', '1&ndash;5'), profile.replace(' disabled', '')
  ]) assert.throws(() => parseProfile(invalid, target));
});

test('A full first page is explicitly marked as limited; an empty page requires evidence', () => {
  const first = profile.replace(row, row.repeat(100)).replace('1&ndash;1', '1&ndash;100').replace(' disabled', '');
  const result = parseProfile(first, target);
  assert.equal(result.titles.length, 100);
  assert.equal(result.limited, true);
  for (const range of ['0', '0&ndash;0', '1&ndash;0']) {
    assert.deepEqual(parseProfile(empty.replace('Articles 0', 'Articles ' + range), target), {titles: [], limited: false});
  }
  const message = empty.replace('Articles 0', '') + '<div id="gsc_a_b">No publications</div>';
  assert.deepEqual(parseProfile(message, target).titles, []);
  for (const invalid of [
    empty.replace(target.user, other.user), empty.replace('雾星', ''), empty.replace(/<link[^>]+>/, ''),
    empty.replace('Articles 0', ''), empty.replace(' disabled', ''), empty + '<div class="gsc_a_tr"></div>'
  ]) assert.throws(() => parseProfile(invalid, target));
});

test('XML parsing keeps mixed markup, dates and affiliations specific to each author', () => {
  assert.deepEqual(parsePubmed(xml, target), [{
    pmid: '999999971', title: '[Blue orbits & paper moons].', doi: '10.0000/mock.0001',
    year: '2025', pubdate: '2025-02-07', journal: 'Paper Moon Reports',
    authors: ['Aster-Q Moondale', 'Echo Fable', 'Paper Moon Group'],
    affiliations: ['Cloudwick Academy'], correction: false
  }]);
  assert.deepEqual(parsePubmed(xml, other)[0].affiliations, ['Frostlight Institute']);
  assert.equal(parsePubmed(xml.replace('Journal Article', 'Published Erratum'), target)[0].correction, true);
  for (const bad of ['<html/>', xml.slice(0, -12), xml.replace('999999971', 'invalid'), '<!ENTITY x "bad">']) {
    assert.throws(() => parsePubmed(bad, target));
  }
});

test('ESearch and EFetch use configured aliases, affiliations, year bounds and no credentials', async t => {
  const calls = offline(t, {
    profile: () => html(profile), search: () => Response.json({esearchresult: {count: '1', idlist: ['999999971']}}),
    fetch: () => reply('text/xml', xml)
  });
  const result = await fetchAll({target});
  assert.equal(result.source, 'PubMed');
  assert.deepEqual(result.papers, parsePubmed(xml, target));
  assert.deepEqual(result.titles, parseProfile(profile, target).titles);
  assert.equal(calls.length, 3);
  assert.equal(calls.find(({url}) => url.hostname === 'scholar.google.com').url.href, profilePage(target));
  const term = calls.find(({url}) => url.pathname.endsWith('esearch.fcgi')).url.searchParams.get('term');
  assert.ok(term.includes('("Mistral Aster"[Full Author Name] OR "Moondale Aster-Q"[Full Author Name])'));
  assert.ok(term.includes('("Cloudwick Academy"[Affiliation] OR "Maple & Cinder Observatory"[Affiliation])'));
  assert.ok(term.includes('2025:' + (new Date().getFullYear() + 1) + '[dp]'));
  assert.equal(calls.find(({url}) => url.pathname.endsWith('efetch.fcgi')).url.searchParams.get('id'), '999999971');
  for (const {url, options} of calls) {
    assert.equal(url.protocol, 'https:');
    assert.ok(['scholar.google.com', 'eutils.ncbi.nlm.nih.gov'].includes(url.hostname));
    assert.equal(options.credentials, 'omit');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.redirect, url.hostname === 'scholar.google.com' ? 'manual' : 'error');
    assert.ok(options.signal instanceof AbortSignal);
  }
});

test('A valid empty ESearch does not trigger fallback or a metadata request', async t => {
  const calls = offline(t, {
    profile: () => html(empty.replace(target.user, other.user).replace('雾星', 'Echo Fable')),
    search: () => Response.json(noHits)
  });
  assert.deepEqual(await fetchAll({target: other}), {source: 'PubMed', papers: [], titles: [], limited: false});
  assert.equal(calls.length, 2);
  const term = calls.find(({url}) => url.pathname.endsWith('esearch.fcgi')).url.searchParams.get('term');
  assert.match(term, /Fable Echo/);
  assert.doesNotMatch(term, /Affiliation|Cloudwick|Moondale/);
});

test('Europe PMC fallback preserves the author filter and recognizes corrections', async t => {
  let page = profile;
  const calls = offline(t, {
    profile: () => html(page), search: () => new Response(null, {status: 503}),
    backup: () => Response.json(backup)
  });
  const result = await fetchAll({target});
  assert.equal(result.source, 'Europe PMC');
  assert.equal(result.papers[0].correction, true);
  assert.equal(result.papers[0].pubdate, '2025-03');
  assert.deepEqual(result.papers[0].affiliations, ['Maple & Cinder Observatory']);
  const query = () => calls.filter(({url}) => url.hostname === 'www.ebi.ac.uk').at(-1).url.searchParams.get('query');
  assert.ok(query().includes('SRC:MED AND (AUTH:"Mistral Aster" OR AUTH:"Moondale Aster-Q")'));
  assert.ok(query().includes('(AFF:"Cloudwick Academy" OR AFF:"Maple & Cinder Observatory")'));
  page = profile.replace(target.user, other.user).replace('雾星', 'Echo Fable');
  const next = await fetchAll({target: other});
  assert.deepEqual(next.papers[0].affiliations, ['Frostlight Institute']);
  assert.doesNotMatch(query(), /AFF:|Cloudwick|Moondale/);
});

test('Errors, incomplete counts and truncated searches cannot pass as no papers', async t => {
  let primary;
  const calls = offline(t, {
    profile: () => html(profile), search: () => Response.json(primary),
    backup: () => Response.json({...backup, hitCount: 2})
  });
  primary = {esearchresult: {count: '1001', idlist: []}};
  await assert.rejects(fetchAll({target}), /1000/);
  assert.equal(calls.length, 2);
  for (primary of [
    {esearchresult: {count: null, idlist: []}}, {esearchresult: {count: '1', idlist: []}},
    {esearchresult: {count: '2', idlist: ['7', '7']}}, {esearchresult: {count: '0'}},
    {ERROR: 'Sample error', ...noHits}, {esearchresult: {...noHits.esearchresult, errorlist: {sample: true}}}
  ]) await assert.rejects(fetchAll({target}), /PubMed.*Europe PMC/);
});

test('Only network failures and redirects permit a fallback tab, never refusals or unexpected HTML', async t => {
  let respond;
  offline(t, {profile: () => respond(), search: () => Response.json(noHits)});
  for (respond of [() => { throw new TypeError('Offline'); }, () => ({type: 'opaqueredirect'})]) {
    await assert.rejects(fetchAll({target}), /Scholar/);
    const result = await fetchAll({target, allowProfileTab: true});
    assert.equal(result.needsProfileTab, true);
    assert.deepEqual(result.papers, []);
    assert.equal(result.titles, undefined);
  }
  for (respond of [
    () => new Response(null, {status: 403}), () => new Response(null, {status: 429}),
    () => html('<h1>Verify</h1>'), () => Response.json({}), () => html(new Uint8Array(4_000_001))
  ]) await assert.rejects(fetchAll({target, allowProfileTab: true}), /Scholar/);
});
