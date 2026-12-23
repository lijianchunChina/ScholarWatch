import {DEFAULT_PERIOD,periodSpec} from './schedule.mjs';

// All user-editable search terms are plain data, never PubMed operators or arbitrary URLs.
const ID = /^[A-Za-z0-9_-]{12}$/;
const clean = s => typeof s === 'string' ? s.normalize('NFC').trim().replace(/\s+/gu,' ') : '';
const fold = s => clean(s).normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase();
const key = s => fold(s).replace(/[^\p{L}\p{N}]/gu,'');

export function profileId(text) {
  const raw = clean(text);
  if (ID.test(raw)) return raw;
  let url;
  try { url = new URL(raw); } catch {}
  if (url && url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      /^scholar\.google\.(?:com|[a-z]{2}|(?:com|co)\.[a-z]{2})$/.test(url.hostname) &&
      url.pathname === '/citations' && url.searchParams.getAll('user').length === 1 &&
      ID.test(url.searchParams.get('user'))) return url.searchParams.get('user');
  throw new Error('请粘贴带有 user= 的 Google Scholar 个人主页链接，或 12 位作者 ID。');
}

export function identity(raw) {
  const user = profileId(raw?.user);
  if (!Array.isArray(raw.names) || !raw.names.length) throw new Error('请填写作者的名和姓。');
  const names = [], units = [], seen = new Set();
  for (const pair of raw.names) {
    const given=clean(pair?.given), family=clean(pair?.family);
    if (!given || !family) throw new Error('每组署名都要填写名和姓。未使用的行可移除。');
    for (const part of [given, family]) {
      if (part.length > 80 || !/^[\p{L}\p{M}\p{Pd}.'’ʼ· ]+$/u.test(part) || !/\p{L}/u.test(part)) {
        throw new Error('请使用论文中的姓名拼写，名和姓分别填写。');
      }
    }
    const sig = (given+'\n'+family).toLowerCase();
    if (!seen.has(sig)) { seen.add(sig); names.push({given, family}); }
  }
  if (!Array.isArray(raw.units ?? [])) throw new Error('请检查单位列表。');
  seen.clear();
  for (const line of (raw.units ?? [])) {
    const unit = clean(line).normalize('NFKC');
    if (!unit) continue;
    if (unit.length>240 || /["\\[\]*\u0000-\u001f<>]/u.test(unit) || !/\p{L}/u.test(unit)) {
      throw new Error('请填写单位名称，不要包含双引号、星号或检索表达式。');
    }
    if (!seen.has(unit.toLowerCase())) {seen.add(unit.toLowerCase()); units.push(unit);}
  }
  const owner = clean(raw.owner);
  if (owner && (!key(owner) || owner.length > 150)) throw new Error('请检查 Scholar 主页显示名。');
  if (names.length>12 || units.length>20 || encodeURIComponent(JSON.stringify({names,units})).length>5700) {
    throw new Error('检索条件过长，请精简署名或单位名称。');
  }
  const period=periodSpec(raw.period);
  const result={user,names,units,owner};
  // Omit the default to retain the exact prior query key on upgrade.
  if (period.from!==DEFAULT_PERIOD.from || period.to!==DEFAULT_PERIOD.to) result.period=period;
  return result;
}

export const displayName = target => target.names[0].given+' '+target.names[0].family;
export const profileLink = target => 'https://scholar.google.com/citations?user='+profileId(target.user)+'&hl=zh-CN';
export const profilePage = target => profileLink(target)+'&pagesize=100&sortby=pubdate';
export const isTargetAuthor = (target,first,last) => target.names.some(
  ({given,family}) => key(given)===key(first) && key(family)===key(last)
);
export const isTargetName = (target,name) => target.names.some(
  ({given,family}) => key(name)===key(given+family) || key(name)===key(family+given)
);
export const ownerMatches = (target,name) => Boolean(key(name)) && (
  isTargetName(target,name) || (Boolean(target.owner) && key(target.owner)===key(name))
);
export function unitMatches(target,affiliations) {
  return !target.units.length || (affiliations || []).some(a=>target.units.some(u=>fold(a).includes(fold(u))));
}
export function queryKey(target) {
  const {user,names,units,owner,period}=identity(target);
  return JSON.stringify([user, names.map(n=>(n.given+'\n'+n.family).toLowerCase()).sort(),
    units.map(s=>s.toLowerCase()).sort(),key(owner),...(period ? [period.from,period.to] : [])]);
}
