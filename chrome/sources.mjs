// Public bibliographic data only. No cookies, credentials, or Scholar search requests.
import {identity, profilePage, isTargetAuthor, ownerMatches} from './identity.mjs';
import {publicationRange, validateRange} from './schedule.mjs';

const NCBI = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/';
const EPMC = 'https://www.ebi.ac.uk/europepmc/webservices/rest/search';
const LIMIT = 1000;

async function download(url, kind) {
  const html = kind === 'html';
  const max = html ? 4_000_000 : 16_000_000;
  let response;
  try {
    response = await fetch(url, {
      credentials: 'omit', referrerPolicy: 'no-referrer', redirect: html ? 'manual' : 'error',
      cache: 'no-store', signal: AbortSignal.timeout(html ? 25000 : 15000)
    });
  } catch (error) {
    const detail = error.name === 'TimeoutError' ? '连接超时' : '网络连接失败';
    throw Object.assign(new Error(detail), {profileNetwork:html});
  }
  if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
    throw Object.assign(new Error('公开主页发生跳转'), {profileRedirect:true});
  }
  if (!response.ok) throw new Error('HTTP ' + response.status);
  const type = response.headers.get('content-type') || '';
  const mime = type.split(';')[0].trim().toLowerCase();
  if (html ? mime !== 'text/html' : !['text/' + kind, 'application/' + kind].includes(mime)) {
    throw new Error('响应格式异常，可能遇到验证页面');
  }
  if (!response.body || Number(response.headers.get('content-length')) > max) {
    throw new Error('响应为空或过大');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new Error('响应过大，已停止读取');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  // Scholar 的中文页有时为 GB2312。Response.text() 会直接按 UTF-8 解码。
  const head = html ? new TextDecoder().decode(bytes.subarray(0, 1500)) : '';
  const charset = (head + ' ' + type).match(/charset\s*=\s*["']?([\w-]+)/i)?.[1] || 'utf-8';
  if (!/^utf-?8$/.test(charset.toLowerCase()) && !(html && /^(gb2312|gbk|gb18030)$/i.test(charset))) {
    throw new Error('不支持的网页编码');
  }
  return new TextDecoder(/^gb/i.test(charset) ? 'gb18030' : 'utf-8', {fatal: true}).decode(bytes);
}

const text = (node, selector) => node?.querySelector(selector)?.textContent.trim() || '';

// Resolve against the bare origin: an empty or fragment-only link must never
// inherit the requested ID and pass identity verification.
function profileID(href) {
  if (!href) return '';
  try {
    const url = new URL(href, 'https://scholar.google.com/');
    const ids = url.searchParams.getAll('user');
    if (url.origin === 'https://scholar.google.com' && url.pathname === '/citations'
        && !url.username && !url.password && ids.length === 1) return ids[0];
  } catch { /* A malformed link is not evidence of the profile ID. */ }
  return '';
}

function emptyProfile(root, config, count, more) {
  if (root.querySelector('.gsc_a_tr') || (more && !more.hasAttribute('disabled'))) return false;
  const body = root.querySelector('#gsc_a_b');
  const zero = ['0', '0-0', '1-0'].includes(count.join('-'));
  const emptyText = /\bno (?:articles|publications)\b|(?:暂无|没有|尚无|未找到)(?:任何|可显示的|已发表的)?(?:文章|论文|出版物)/i;
  if (!(zero && (more || body)) && !(count.length === 0 && emptyText.test(body?.textContent || ''))) return false;
  // With no article links, require independent page-level evidence of the ID.
  const links = root.querySelectorAll('link[rel="canonical"],meta[property="og:url"],' +
    '#gsc_prf_pup-img,#gsc_prf img[src],#gsc_a_t a[href],#gsc_prf a[href]');
  const ids = Array.from(links, node => profileID(node.getAttribute('href')
    || node.getAttribute('content') || node.getAttribute('src'))).filter(Boolean);
  for (const field of root.querySelectorAll('input[name="user"][value]')) ids.push(field.value);
  return ids.length > 0 && ids.every(id => id === config.user);
}

export function parseProfile(htmlString, target) {
  const config = identity(target);
  // Template content is inert. Do not attach any remote markup or resources to the page.
  const doc = new DOMParser().parseFromString('<!doctype html>', 'text/html');
  const template = doc.createElement('template');
  template.innerHTML = htmlString;
  const root = template.content;
  const owner = text(root, '#gsc_prf_in');
  if (!owner) {
    throw new Error('未能核实 Scholar 公开主页，可能遇到登录或验证页面');
  }
  if (!ownerMatches(config, owner)) {
    throw new Error('Scholar 主页姓名与署名不符，请在“作者与单位”核对主页链接和主页显示名。');
  }
  const titles = Array.from(root.querySelectorAll('a.gsc_a_at'), link => {
    const title = link.textContent.replace(/\s+/g, ' ').trim();
    if (profileID(link.getAttribute('href')) !== config.user || !title) {
      throw new Error('Scholar 论文链接或档案编号不符');
    }
    return title;
  });
  const count = text(root, '#gsc_a_nn').match(/\d+/g) || [];
  const more = root.querySelector('#gsc_bpf_more');
  if (!titles.length && emptyProfile(root, config, count, more)) return {titles, limited:false};
  if (!more || !titles.length || titles.length > 100 || count.length < 2 || count[0] !== '1'
      || +count.at(-1) !== titles.length) {
    throw new Error('Scholar 主页不完整或页面结构已改变');
  }
  const limited = !more.hasAttribute('disabled');
  if (limited && titles.length < 100) throw new Error('Scholar 只返回了部分记录，不能可靠比对');
  return {titles, limited};
}

const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');

// The electronic release can be in the search window even when the issue is later.
function electronicDay(node) {
  const year = text(node, 'Year'), month = text(node, 'Month'), day = text(node, 'Day');
  if (!/^[1-9]\d{3}$/.test(year) || !/^\d{1,2}$/.test(day)) return '';
  const m = /^\d{1,2}$/.test(month) ? Number(month) : months.indexOf(month) + 1;
  if (m < 1 || m > 12) return '';
  const value = year + '-' + String(m).padStart(2, '0') + '-' + day.padStart(2, '0');
  const normalized = new Date(value + 'T00:00:00Z');
  return Number.isFinite(normalized.getTime()) && normalized.toISOString().startsWith(value) ? value : '';
}

function paper(config, {pmid, doi, title, journal, year, month, day, people, types}) {
  const authors = [], units = new Set();
  for (const {first, last, affiliations} of people) {
    const full = [first, last].filter(Boolean).join(' ').trim();
    if (full) authors.push(full);
    if (isTargetAuthor(config, first || '', last || '')) {
      for (const a of affiliations) if (a?.trim()) units.add(a.trim());
    }
  }
  title = (title || '').trim();
  pmid = String(pmid || '');
  if (!/^\d+$/.test(pmid) || !title || !authors.length) throw new Error('文献缺少 PMID、题名或作者');
  const correction = types.some(t => /^(published erratum|erratum|correction|corrigendum|retraction of publication)$/i.test(t))
    || /^\[?(?:(?:author |publisher )?correction|corrigendum|erratum|retraction)(?:\s+(?:to|for|of)\b|:)/i.test(title);
  const m = Number(month) || months.indexOf(month) + 1;
  year = String(year || '');
  let pubdate = year;
  if (year && m >= 1 && m <= 12) {
    pubdate += '-' + String(m).padStart(2, '0');
    if (day && +day >= 1 && +day <= 31) pubdate += '-' + day.padStart(2, '0');
  }
  return {pmid, doi: (doi || '').trim(), title, journal: journal || '', year, pubdate,
          authors, affiliations: [...units], correction};
}

export function parsePubmed(xmlString, target) {
  const config = identity(target);
  // NCBI includes an external DTD declaration. No DTD or entity expansion is needed.
  if (/<!ENTITY\b/i.test(xmlString)) throw new Error('PubMed XML 包含异常实体声明');
  const xml = xmlString.replace(/<!DOCTYPE\s+PubmedArticleSet\s+[^>]*>/i, '');
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const articles = doc.querySelectorAll('PubmedArticleSet > PubmedArticle');
  if (doc.documentElement.nodeName !== 'PubmedArticleSet' || !articles.length || doc.querySelector('parsererror, ERROR')) {
    throw new Error('PubMed XML 为空或格式不完整');
  }
  return Array.from(articles, node => {
    const work = node.querySelector('MedlineCitation > Article');
    if (!work) throw new Error('PubMed 缺少文章信息');
    const issue = work.querySelector('Journal > JournalIssue > PubDate');
    const date = issue || work.querySelector('ArticleDate');
    const entry = paper(config, {
      pmid: text(node, 'MedlineCitation > PMID'),
      doi: text(node, 'PubmedData > ArticleIdList > ArticleId[IdType="doi"]') || text(work, 'ELocationID[EIdType="doi"]'),
      title: text(work, 'ArticleTitle') || text(work, 'VernacularTitle'),
      journal: text(work, 'Journal > Title'),
      year: text(date, 'Year') || text(date, 'MedlineDate').slice(0, 4),
      month: text(date, 'Month'), day: text(date, 'Day'),
      people: Array.from(work.querySelectorAll('AuthorList > Author'), person => ({
        first: text(person, 'ForeName') || text(person, 'Initials'),
        last: text(person, 'LastName') || text(person, 'CollectiveName'),
        affiliations: Array.from(person.querySelectorAll('AffiliationInfo > Affiliation'), a => a.textContent)
      })),
      types: Array.from(work.querySelectorAll('PublicationTypeList > PublicationType'), t => t.textContent.trim())
    });
    const electronic = issue && work.querySelector('ArticleDate[DateType="Electronic"]');
    if (electronic && entry.pubdate) {
      const onlineDate = electronicDay(electronic);
      if (onlineDate && onlineDate !== entry.pubdate) entry.onlineDate = onlineDate;
    }
    return entry;
  });
}

function complete(ids, count) {
  const valid = Number.isSafeInteger(count) || (typeof count === 'string' && /^(0|[1-9]\d*)$/.test(count));
  if (valid && Number(count) > LIMIT) {
    throw Object.assign(new Error('检索结果超过 ' + LIMIT + ' 篇，请缩短发表时间范围、增加单位或使用更完整的署名'), {overLimit:true});
  }
  return valid && Array.isArray(ids) && ids.length === Number(count)
    && new Set(ids).size === ids.length && ids.every(id => typeof id === 'string' && /^\d+$/.test(id));
}

function wholeYears({from, to}) {
  return from.endsWith('-01-01') && to.endsWith('-12-31');
}

function dateFilter(range, europePMC) {
  const {from, to} = range;
  if (wholeYears(range)) {
    const start = from.slice(0, 4), end = to.slice(0, 4);
    return europePMC ? 'PUB_YEAR:[' + start + ' TO ' + end + ']' : start + ':' + end + '[dp]';
  }
  // Use the supplied calendar days verbatim. UTC conversion could move either boundary.
  return europePMC ? 'FIRST_PDATE:[' + from + ' TO ' + to + ']' :
    from.replaceAll('-', '/') + ':' + to.replaceAll('-', '/') + '[dp]';
}

function queryFor(config, range, europePMC) {
  const names = config.names.map(({family, given}) => family + ' ' + given);
  const group = (values, prefix, suffix) => '(' + values.map(value => prefix + '"' + value + '"' + suffix).join(' OR ') + ')';
  const parts = europePMC ? ['SRC:MED', group(names, 'AUTH:', '')] : [group(names, '', '[Full Author Name]')];
  if (config.units.length) {
    parts.push(europePMC ? group(config.units, 'AFF:', '') : group(config.units, '', '[Affiliation]'));
  }
  parts.push(dateFilter(range, europePMC));
  return parts.join(' AND ');
}

async function ncbi(config, range) {
  const term = queryFor(config, range, false);
  const params = {db: 'pubmed', tool: 'ScholarWatch'};
  const url = NCBI + 'esearch.fcgi?' + new URLSearchParams({...params, term, retmode: 'json', retmax: LIMIT});
  const data = JSON.parse(await download(url, 'json'));
  const result = data.esearchresult;
  const ids = result?.idlist;
  if (data.error || data.ERROR || result?.errorlist || result?.ERROR || result?.error || !complete(ids, result?.count)) {
    throw new Error('PubMed 检索结果异常或不完整');
  }
  const papers = [];
  for (let i = 0; i < ids.length; i += 50) {
    // Respect the 3 requests/second limit for unauthenticated E-utilities clients.
    await new Promise(resolve => setTimeout(resolve, 450));
    const query = new URLSearchParams({...params, id: ids.slice(i, i + 50).join(','), retmode: 'xml'});
    papers.push(...parsePubmed(await download(NCBI + 'efetch.fcgi?' + query, 'xml'), config));
  }
  const found = new Set(papers.map(p => p.pmid));
  if (papers.length !== ids.length || !ids.every(id => found.has(id))) throw new Error('返回的 PMID 与检索列表不符');
  return papers;
}

async function europe(config, range) {
  const query = queryFor(config, range, true);
  const url = EPMC + '?' + new URLSearchParams({query, format: 'json', resultType: 'core', pageSize: LIMIT});
  const data = JSON.parse(await download(url, 'json'));
  const entries = data.resultList?.result;
  if (data.error || data.ERROR || !Array.isArray(entries) || !complete(entries.map(item => item.pmid), data.hitCount)) {
    throw new Error('Europe PMC 检索结果异常或不完整');
  }
  return entries.map(item => paper(config, {
    pmid: item.pmid, doi: item.doi, title: item.title, year: item.pubYear,
    journal: item.journalInfo?.journal?.title, month: item.journalInfo?.monthOfPublication,
    types: item.pubTypeList?.pubType || [],
    people: item.authorList.author.map(person => ({
      first: person.firstName || person.initials, last: person.lastName || person.collectiveName,
      affiliations: (person.authorAffiliationDetailsList?.authorAffiliation || []).map(a => a.affiliation)
    }))
  }));
}

async function publications(config, range) {
  try {
    return {source: 'PubMed', papers: await ncbi(config, range)};
  } catch (primary) {
    if (primary.overLimit) throw primary;
    try {
      return {source: 'Europe PMC', papers: await europe(config, range)};
    } catch (backup) {
      throw new Error('PubMed 检索失败（' + primary.message + '），Europe PMC 检索失败（' + backup.message + '）');
    }
  }
}

export async function fetchAll({allowProfileTab=false, target, range}={}) {
  const config = identity(target);
  const period = range === undefined ? publicationRange(config.period) : validateRange(range);
  const profile = download(profilePage(config), 'html').then(html => parseProfile(html, config)).catch(error => {
    // Only a transport failure or an opaque redirect can use the normal profile page.
    // Never retry an explicit denial, rate limit, challenge or unverified DOM this way.
    if (allowProfileTab && (error.profileNetwork || error.profileRedirect)) {
      return {needsProfileTab:true, reason:error.message};
    }
    throw new Error('Scholar 主页读取失败（' + error.message + '）');
  });
  const [articles, page] = await Promise.all([publications(config, period), profile]);
  return {...articles, ...page};
}
