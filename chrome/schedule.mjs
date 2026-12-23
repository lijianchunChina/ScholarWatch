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
