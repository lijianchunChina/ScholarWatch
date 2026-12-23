import {publicationRange} from './schedule.mjs';
// Comparison and review state are independent of Chrome and the network.
import {identity, profileLink, isTargetName, unitMatches, queryKey} from './identity.mjs';

const letters = 'αβγδεζηθικλμνξοπρστυφχψω';
const names = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega'.split(' ');
const greek = new Map([...letters].map((letter, i) => [letter, names[i]]));
const entities = new Map(Object.entries({
  amp: '&', quot: '"', lt: '<', gt: '>', apos: "'", nbsp: ' ', hellip: '…',
  ndash: '–', mdash: '—', hyphen: '‐', micro: 'µ', lsquo: '‘', rsquo: '’',
  ldquo: '“', rdquo: '”', thinsp: ' ', ensp: ' ', emsp: ' ',
}));
for (const [letter, name] of greek) {
  entities.set(name, letter);
  entities.set(name[0].toUpperCase() + name.slice(1), letter.toUpperCase());
}

// Sources already decode XML/HTML. Resolve common remaining entities without a DOM.
export function cleanTitle(raw) {
  let text = raw.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (original, code) => {
    if (!code.startsWith('#')) return entities.get(code) ?? original;
    const n = Number(code.slice(1).replace(/^x/i, '0x'));
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff)
      ? String.fromCodePoint(n) : '�';
  }).replace(/\s+/g, ' ').trim();
  // A review suffix can be inside or outside translation brackets.
  for (let i = 0; i < 2; i++) {
    text = text.replace(/(?<!\.)[.。]$/u, '').trim().replace(/\s*\(review\)$/i, '').trim();
    if (/^\[[^[]*\]$/u.test(text)) text = text.slice(1, -1).trim();
  }
  return text;
}

function key(title) {
  return cleanTitle(title).normalize('NFKC').toLowerCase()
    .replace(/ς/g, 'σ').replace(/ß/g, 'ss')
    .replace(/[α-ω]/gu, ch => greek.get(ch) ?? ch)
    .replace(/[^\p{L}\p{N}]/gu, '');
}

// As in Python's SequenceMatcher(autojunk=False), take the longest shared
// contiguous block, then compare the unmatched pieces to its left and right.
function similarity(a, b, minimum) {
  const total = a.length + b.length;
  if (2 * Math.min(a.length, b.length) / total < minimum) return 0;
  const positions = new Map();
  for (let j = 0; j < b.length; j++) {
    if (!positions.has(b[j])) positions.set(b[j], []);
    positions.get(b[j]).push(j);
  }
  let shared = 0;
  const parts = [[0, a.length, 0, b.length]];
  const runs = new Uint32Array(b.length + 1);
  while (parts.length) {
    const [al, ah, bl, bh] = parts.pop();
    let longest = 0, x = 0, y = 0;
    runs.fill(0, bl, bh + 1);
    for (let i = al; i < ah; i++) {
      const offsets = positions.get(a[i]) ?? [];
      // Descending j preserves previous-row lengths at j-1.
      for (let k = offsets.length - 1; k >= 0; k--) {
        const j = offsets[k];
        if (j < bl) break;
        if (j >= bh) continue;
        const length = runs[j + 1] = (i > al && j > bl && a[i - 1] === b[j - 1] ? runs[j] : 0) + 1;
        const start = i + 1 - length;
        if (length > longest || (length === longest && start === x && j + 1 - length < y)) {
          longest = length;
          x = start;
          y = j + 1 - length;
        }
      }
    }
    if (!longest) continue;
    shared += longest;
    if (al < x && bl < y) parts.push([al, x, bl, y]);
    if (x + longest < ah && y + longest < bh) parts.push([x + longest, ah, y + longest, bh]);
  }
  return 2 * shared / total;
}

function compare(raw, candidates) {
  const query = key(raw);
  if (!query) return ['missing', ''];
  let truncated = '';
  for (const [title, candidate] of candidates) {
    if (candidate === query) return ['matched', title];
    if (candidate.length >= 80 && /(?:…|\.{3})\s*$/u.test(title) && query.startsWith(candidate)) {
      truncated = title;
    }
  }
  if (truncated) return ['matched', truncated];
  let best = 0.84, near = '';
  for (const [title, candidate] of candidates) {
    const ratio = similarity(query, candidate, best);
    if (ratio >= best) {
      best = ratio;
      near = title;
    }
  }
  return near ? ['similar', near] : ['missing', ''];
}

export function compareTitle(raw, titles) {
  return compare(raw, titles.map(title => [title, key(title)]));
}

// RFC 3986 quoting matches urllib.parse.quote(safe=""). No Scholar write request.
function encode(value) {
  return encodeURIComponent(value).replace(/[!'()*]/g, ch => '%' + ch.charCodeAt(0).toString(16).toUpperCase());
}

export function addLink(title, stamp = Date.now(), target = undefined) {
  return importLink(title, stamp, profileLink(identity(target)));
}

function importLink(title, stamp, profile) {
  const words = title.replace(/"/g, ' ').trim().split(/\s+/).slice(0, 8).join(' ');
  const path = '/citations?view_op=import_lookup&hl=zh-CN&imq=' + encode('"' + words + '"') + '&json=&btnA=1';
  return profile + '#d=gsc_md_iad&t=' + stamp + '&u=' + encode(path);
}

function group(paper, ignored) {
  if (paper.correction) return 'correction';
  if (paper.match === 'matched') return 'matched';
  return ignored.has(paper.pmid) ? 'ignored' : 'pending';
}

export function classify(state = {}) {
  const buckets = {pending: [], matched: [], correction: [], ignored: []};
  const ignored = new Set(state.ignored ?? []);
  for (const record of state.records ?? []) buckets[group(record, ignored)].push(record);
  return buckets;
}

export function buildState(old, {source, papers, titles, limited}, now = Date.now(), target = undefined, range = undefined) {
  const config = identity(target);
  const profile = profileLink(config);
  const scope = queryKey(config);
  // Use the same calendar dates as the reader, even if a job crosses midnight.
  const period=range ?? (config.period ? publicationRange(config.period,now) :
    {from:'2025-01-01',to:(new Date(now).getFullYear()+1)+'-12-31'});
  if (old?.profile !== profile) old = {};
  const sameScope = old.queryKey === scope;
  if (sameScope && titles.length < (old.profile_count ?? 0) * 0.8) {
    throw new Error('主页条目数异常减少，保留上次结果，请核对 Scholar 主页');
  }
  const prior = old.records ?? [];
  if (sameScope && papers.length < 0.75 * (old.source_count ?? prior.length)) {
    throw new Error('检索结果异常减少，保留上次结果，请核对 PubMed');
  }
  const date = new Date(now);
  const stamp = date.toISOString();
  const previous = new Map(prior.map(p => [p.pmid, p]));
  const ignored = new Set(old.ignored ?? []);
  const candidates = titles.map(title => [title, key(title)]);
  const records = papers.map(p => {
    const before = previous.get(p.pmid);
    const display = cleanTitle(p.title);
    let [match, near] = compare(display, candidates);
    const record = {...p};
    delete record.stale;
    delete record.historical;
    if (limited && before?.match === 'matched' && match !== 'matched' && before.title === p.title) {
      match = 'matched';
      near = before.near;
      record.historical = true;
    }
    const confirmName = p.authors.some(name => isTargetName(config, name));
    return {
      ...record, title_display: display, match, near,
      confirm_name: confirmName,
      confirm_unit: confirmName && unitMatches(config, p.affiliations),
      url: 'https://pubmed.ncbi.nlm.nih.gov/' + p.pmid + '/',
      add_url: importLink(display, date.getTime(), profile),
      first_seen: before?.first_seen ?? stamp,
    };
  });

  // Changes in a data source should not silently discard an outstanding review.
  const seen = new Set(papers.map(p => p.pmid));
  const missing = sameScope ? prior.filter(p => !seen.has(p.pmid)) : [];
  for (const p of missing) {
    if (['pending', 'ignored'].includes(group(p, ignored))) {
      const [match, near] = compare(p.title, candidates);
      records.push({...p, stale: true, match, near});
    }
  }
  records.sort((a, b) => (b.pubdate || b.year || '').localeCompare(a.pubdate || a.year || ''));
  const warnings = [];
  if (limited) warnings.push('本次只能看到主页按年份排序的前 100 条，部分旧记录参考历史比对。');
  if (source !== 'PubMed') warnings.push('PubMed 暂不可用，改用 Europe PMC 的 MED 记录，发表日期口径可能与 PubMed 不同。');
  if (missing.length) warnings.push('上次部分记录未在本次检索中出现，未处理的候选仍保留供核对。');
  return {
    records, ignored: [...ignored], profile, queryKey: scope, profile_count: titles.length,
    source, source_count: papers.length, start: Number(period.from.slice(0,4)), end: Number(period.to.slice(0,4)),
    from: period.from, to: period.to,
    checked_at: stamp, warnings,
  };
}
