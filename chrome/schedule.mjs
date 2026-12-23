export const DEFAULTS = {enabled:true, day:1, time:'09:00', notify:true};
export function settings(input={}) {
  const {enabled, day, time, notify} = {...DEFAULTS, ...input};
  if (!Number.isInteger(day) || day < 0 || day > 6 ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) || typeof enabled !== 'boolean' ||
      typeof notify !== 'boolean') throw new Error('请确认检查日期与时间');
  return {enabled, day, time, notify};
}

// Schedule by local calendar dates instead of 168-hour intervals, including across DST.
export function nextWeek(config, now=Date.now()) {
  if (!config.enabled) return null;
  const date = new Date(now);
  const [h,m] = config.time.split(':').map(Number);
  date.setDate(date.getDate() + (config.day - date.getDay() + 7) % 7);
  date.setHours(h,m,0,0);
  if (date.getTime() <= now) date.setDate(date.getDate() + 7);
  return date.getTime();
}

export function nextAfterFailure(config, count, now=Date.now()) {
  const next = nextWeek(config, now);
  if (!next || count > 3) return next;
  return Math.min(next, now + [0, 30, 180, 1440][count]*60000);
}

// The publication window is per author. Clock settings are shared and unchanged.
export const DEFAULT_PERIOD = Object.freeze({from:'2025-01-01', to:'nextYear'});

export function localDay(now=Date.now()) {
  const d=new Date(now);
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
}
function validDay(s) {
  if (typeof s!=='string' || !/^[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}$/.test(s)) return false;
  const day=new Date(s+'T00:00:00Z');
  return Number.isFinite(day.getTime()) && day.toISOString().startsWith(s+'T');
}
export function validateRange(range) {
  const {from,to}=range || {};
  if (!validDay(from) || !validDay(to)) throw new Error('请填写有效的发表起止日期。');
  if (from>to) throw new Error('发表开始日期不能晚于结束日期。');
  return {from,to};
}
export function periodSpec(period=DEFAULT_PERIOD) {
  const {from,to}=period || {};
  if (to!=='today' && to!=='nextYear') return validateRange(period);
  if (!validDay(from)) throw new Error('请填写有效的发表开始日期。');
  return {from,to};
}
export function publicationRange(period,now=Date.now()) {
  const {from,to}=periodSpec(period);
  const end=to==='today' ? localDay(now) : to==='nextYear' ? (new Date(now).getFullYear()+1)+'-12-31' : to;
  return validateRange({from,to:end});
}
export function periodLabel(period) {
  const {from,to}=periodSpec(period);
  if (from===DEFAULT_PERIOD.from && to==='nextYear') return '2025 年初至明年底';
  if (to==='today' && from.endsWith('-01-01')) return from.slice(0,4)+' 年至今';
  return from.replaceAll('-','.')+' 至 '+(to==='today'?'今天':to==='nextYear'?'明年底':to.replaceAll('-','.'));
}
