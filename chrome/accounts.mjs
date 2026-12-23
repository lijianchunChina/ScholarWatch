import {identity,profileLink,queryKey} from './identity.mjs';
import {publicationRange} from './schedule.mjs';
import {classify} from './core.mjs';

// Fresh installations have no profile, no queue and no scheduled network requests.
export function accounts(raw={}) {
  if (!raw.target) return [];
  const first = {
    target: identity(raw.target),
    snapshot: raw.snapshot || undefined,
    error: raw.error || '', failures:raw.failures || 0, failedAt:raw.failedAt || null,
    due:raw.primaryDue === undefined ? raw.nextAt : raw.primaryDue
  };
  return [first,...(raw.others || []).map(entry=>({...entry,target:identity(entry.target),snapshot:entry.snapshot || undefined}))];
}
export function accountKey(entry) { return queryKey(entry.target); }
export function pending(entry) { return classify(entry.snapshot || undefined).pending; }
export function nextTime(entries) {
  const times=entries.map(row=>row.due).filter(n=>Number.isFinite(n) && n>0);
  return times.length ? Math.min(...times) : null;
}
export function packed(entries) {
  if (!entries.length) return {nextAt:null,primaryDue:null,others:[]};
  const [main,...others]=entries;
  const {target,error,failures,failedAt}=main;
  return {
    target, snapshot:main.snapshot || null, error, failures, failedAt,
    primaryDue:main.due ?? null, others, nextAt:nextTime(entries)
  };
}
export function retainedIgnored(raw,entries) {
  const saved={...raw.ignoredByProfile};
  for (const entry of entries) {
    if (entry.snapshot?.profile===profileLink(entry.target)) {
      saved[entry.target.user]=entry.snapshot.ignored || [];
    }
  }
  return saved;
}
export function changeAuthor(raw, msg) {
  const entries=accounts(raw);
  const saved=retainedIgnored(raw,entries);
  const add=msg.action==='add';
  const i=add ? entries.length : entries.findIndex(e=>e.target.user===msg.user);
  if (!add && (i<0 || msg.original!==accountKey(entries[i]))) {
    throw new Error('当前作者设置已更改，请重新打开设置。');
  }
  if (msg.action==='remove') {
    if (entries.length===1) throw new Error('请至少保留一位作者，或暂停自动检查。');
    entries.splice(i,1);
    return {entries,selected:entries[0].target.user,saved};
  }
  if (!['add','edit'].includes(msg.action)) throw new Error('无效设置操作');
  const target=identity(msg.target);
  publicationRange(target.period);
  if (entries.some((e,n)=>i!==n && e.target.user===target.user)) throw new Error('这个主页已在列表中，请直接编辑对应的作者。');
  const changed=add || queryKey(target)!==accountKey(entries[i]);
  if (changed) {
    const previous=entries[i];
    const snapshot=previous?.target.user===target.user ? previous.snapshot : undefined;
    entries[i]={target,snapshot,failures:0,failedAt:null,error:'',due:Date.now()};
  } else entries[i].target=target;
  return {entries, selected:target.user,saved, checkUser:changed ? target.user : null};
}
