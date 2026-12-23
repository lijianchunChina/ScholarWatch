import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {test} from 'node:test';
import {fetchAll,parsePubmed} from '../chrome/sources.mjs';

const target = {user:'Example0001A', names:[{given:'Sky',family:'Example'}], units:['Fictional College']};
const dates = {from:'2020-02-29',to:'2022-06-07'};
const run = range => fetchAll({target, range, allowProfileTab:true});

// Keep these query tests offline and independent of the Scholar page parser.
function intercept(t) {
  const requests = {urls:[], primary:{esearchresult:{count:'0',idlist:[]}},
    backup:{hitCount:0,resultList:{result:[]}}};
  t.mock.method(globalThis,'fetch', async input => {
    const url = new URL(input);
    requests.urls.push(url);
    if (url.hostname === 'scholar.google.com') throw new TypeError('Offline profile');
    if (url.pathname.endsWith('/esearch.fcgi')) return Response.json(requests.primary);
    if (url.hostname === 'www.ebi.ac.uk') return Response.json(requests.backup);
    throw new Error('Unexpected request');
  });
  return requests;
}

test('an invalid range is rejected before any network request', async t => {
  const {urls} = intercept(t);
  for (const range of [null, {}, {from:dates.from}, {to:dates.to},
    {...dates,from:'2021-02-29'}, {...dates,to:'2022-04-31'},
    {...dates,to:'2022-6-7'}, {...dates,to:'2022-06-07 OR all'},
    {from:dates.to, to:dates.from}]) {
    await assert.rejects(run(range));
  }
  assert.equal(urls.length,0);
});

test('PubMed keeps both selected calendar endpoints and treats zero hits as valid', async t => {
  const {urls} = intercept(t);
  const result = await run(dates);
  assert.equal(result.source, 'PubMed');
  assert.equal(result.needsProfileTab, true);
  assert.deepEqual(result.papers, []);
  assert.equal(urls.length,2);
  assert.ok(urls.at(-1).searchParams.get('term').endsWith(' AND 2020/02/29:2022/06/07[dp]'));
});

test('the fallback uses both exact days, including a one-day search', async t => {
  const fixture = intercept(t);
  fixture.primary = {ERROR:'Simulated PubMed error'};
  for (const range of [dates, {from:dates.to,to:dates.to}]) {
    const result = await run(range);
    assert.equal(result.source, 'Europe PMC');
    assert.deepEqual(result.papers, []);
    const term = fixture.urls.at(-2).searchParams.get('term');
    const query = fixture.urls.at(-1).searchParams.get('query');
    assert.ok(term.endsWith((range.from + ':' + range.to).replaceAll('-', '/') + '[dp]'));
    assert.ok(query.endsWith(' AND FIRST_PDATE:[' + range.from + ' TO ' + range.to + ']'));
    assert.ok(query.includes('AFF:"Fictional College"'));
    assert.doesNotMatch(query,/PUB_YEAR/);
  }
});

test('full calendar years keep the year filter and the legacy default still works', async t => {
  const fixture = intercept(t);
  fixture.primary = {ERROR:'Simulated PubMed error'};
  for (const [range,first,last] of [[undefined,2025,new Date().getFullYear()+1],
    [{from:'2013-01-01',to:'2018-12-31'},2013,2018]]) {
    await run(range);
    assert.ok(fixture.urls.at(-2).searchParams.get('term').endsWith(first + ':' + last + '[dp]'));
    assert.ok(fixture.urls.at(-1).searchParams.get('query').endsWith('PUB_YEAR:[' + first + ' TO ' + last + ']'));
  }
});

test('oversized and incomplete responses cannot become empty date results', async t => {
  const fixture = intercept(t);
  fixture.primary = {esearchresult:{count:'1001',idlist:[]}};
  await assert.rejects(run(dates),/1000/);
  assert.equal(fixture.urls.length,2);
  fixture.primary = {esearchresult:{count:'1',idlist:[]}};
  fixture.backup.hitCount = 1;
  await assert.rejects(run(dates),/PubMed.*Europe PMC/);
  fixture.backup.hitCount = 1001;
  await assert.rejects(run(dates),/1000/);
});

test('the saved per-author period applies to direct checks without a reader override', async t=>{
  const {urls}=intercept(t);
  await fetchAll({target:{...target,period:dates},allowProfileTab:true});
  assert.ok(urls.at(-1).searchParams.get('term').endsWith('2020/02/29:2022/06/07[dp]'));
});

test('PubMed keeps a distinct online-first day without replacing the issue date', t=>{
  const {JSDOM}=createRequire(import.meta.url)('jsdom');
  const {window}=new JSDOM('');
  const previous=globalThis.DOMParser;
  globalThis.DOMParser=window.DOMParser;
  t.after(()=>{
    if (previous) globalThis.DOMParser=previous;
    else delete globalThis.DOMParser;
    window.close();
  });
  const issue='<Journal><JournalIssue><PubDate><Year>2025</Year><Month>Mar</Month><Day>4</Day></PubDate></JournalIssue></Journal>';
  const read=(day,month='02',year='2024',print=issue)=>{
    const electronic=day===null ? '' :
      `<ArticleDate DateType="Electronic"><Year>${year}</Year><Month>${month}</Month><Day>${day}</Day></ArticleDate>`;
    const xml=`<PubmedArticleSet><PubmedArticle><MedlineCitation><PMID>123</PMID><Article>
      ${print}<ArticleTitle>Fictional study</ArticleTitle><AuthorList><Author><LastName>Example</LastName></Author></AuthorList>
      ${electronic}</Article></MedlineCitation></PubmedArticle></PubmedArticleSet>`;
    return parsePubmed(xml,target)[0];
  };
  const base=read(null);
  assert.equal(base.pubdate,'2025-03-04');
  assert.equal(base.year,'2025');
  assert.ok(!('onlineDate' in base));
  assert.deepEqual(read('7','2'),{...base,onlineDate:'2024-02-07'});
  assert.deepEqual(read('29','02'),{...base,onlineDate:'2024-02-29'});
  assert.deepEqual(read('04','03','2025'),base);
  assert.deepEqual(read('29','02','2023'),base);
  assert.deepEqual(read(''),base);
  const onlyOnline=read('07','02','2024','');
  assert.equal(onlyOnline.pubdate,'2024-02-07');
  assert.ok(!('onlineDate' in onlyOnline));
});
