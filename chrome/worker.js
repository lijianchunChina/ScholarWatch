import {accounts, accountKey, packed, pending, retainedIgnored, changeAuthor, nextTime} from './accounts.mjs';
import {profileLink, displayName} from './identity.mjs';
import { checkAccess, readInTab, receiveProfile } from './backup.mjs';
import { buildState, classify } from './core.mjs';
import { settings, nextWeek, nextAfterFailure, publicationRange } from './schedule.mjs';

const TIMER = 'paper-check';
const NOTICE = 'scholarwatch';
const db = chrome.storage.local;
const readerURL = chrome.runtime.getURL('reader.html');
const readerActive = async () => (await chrome.runtime.getContexts({
  contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [readerURL]
})).length > 0;
let running = false;
const checkingUsers = new Set();
// Ignore remote data as code. The page reader can only return this profile's titles.
chrome.storage.local.setAccessLevel?.({accessLevel:'TRUSTED_CONTEXTS'}).catch(()=>{});

async function collect(target,range) {
  await checkAccess();
  if (await readerActive()) await chrome.offscreen.closeDocument();
  await chrome.offscreen.createDocument({
    url:'reader.html', reasons:['DOM_PARSER'], justification:'在本机解析 PubMed 的 XML 和 Scholar 公开主页的题名。'
  });
  try {
    const response = await chrome.runtime.sendMessage({to:'reader', op:'collect',target,range});
    if (!response?.data) throw new Error(response?.error || '未收到完整的文献数据');
    const data = response.data;
    if (!data.needsProfileTab) return data;
    await db.set({readingTab:true});
    try {
      const page = await readInTab(undefined,target);
      return {source:data.source, papers:data.papers, ...page, viaTab:true};
    } catch (e) {
      throw new Error('Scholar ' + data.reason + '。' + e.message);
    }
  } finally {
    await chrome.offscreen.closeDocument().catch(() => {});
  }
}

async function badge(entries, busy=false) {
  const error=entries.some(e=>e.error);
  const count=entries.reduce((n,e)=>n+pending(e).length,0);
  const text = busy ? '…' : error ? '!' : count ? String(count) : '';
  const description = !entries.length ? '请先设置作者与单位' : busy ? '正在核对论文' : error ? '检查未完成，点击查看' :
    count ? count + ' 篇待审核' : '论文审核';
  await Promise.all([
    chrome.action.setBadgeText({text}),
    chrome.action.setBadgeBackgroundColor({color:error ? '#ae4b19' : '#006654'}),
    chrome.action.setTitle({title:'ScholarWatch · ' + description})
  ]);
}

async function setAlarm(nextAt) {
  if (nextAt) await chrome.alarms.create(TIMER, {when:nextAt});
  else await chrome.alarms.clear(TIMER);
}

async function alertUser(title,message) {
  await chrome.notifications.create(NOTICE, {
    type:'basic', iconUrl:chrome.runtime.getURL('icons/128.png'), title, message
  }).catch(() => {}); // Badges and review still work if OS notifications are off.
}

async function check(users=null) {
  if (running) return;
  running=true;
  try {
    const raw=await db.get(null);
    const prefs=settings(raw.prefs);
    const entries=accounts(raw);
    const chosen=entries.filter(e=>!users || users.includes(e.target.user));
    if (!chosen.length) return;
    for (const e of chosen) checkingUsers.add(e.target.user);
    const saved=retainedIgnored(raw,entries);
    const hadError=entries.some(e=>e.error);
    const failed=[];
    let added=0;
    for (const [index,entry] of chosen.entries()) {
      const {target}=entry;
      // One request group at a time. Do not let a single unavailable profile
      // prevent the remaining authors from updating.
      const deadline=prefs.enabled ? Date.now()+180000 : null;
      await db.set({startedAt:Date.now(),nextAt:deadline,readingTab:false,checking:target.user});
      await setAlarm(deadline);
      await badge(entries,true);
      if (index) await new Promise(resolve=>setTimeout(resolve,500));
      try {
        const range=publicationRange(target.period);
        const data=await collect(target,range);
        const before=new Set(pending(entry).map(p=>p.pmid));
        const previous=entry.snapshot || {profile:profileLink(target),ignored:saved[target.user] || []};
        const snapshot=buildState(previous,data,Date.now(),target,range);
        if (data.viaTab) snapshot.viaTab=true;
        Object.assign(entry,{snapshot,due:nextWeek(prefs),error:'',failures:0,failedAt:null});
        added+=pending(entry).filter(p=>!before.has(p.pmid)).length;
      } catch (e) {
        const failures=entry.failures+1;
        const error=String(e.message || '网络连接失败').slice(0,250);
        Object.assign(entry,{error,failures,due:nextAfterFailure(prefs,failures),failedAt:Date.now()});
        if (failures===1 || failures===4) failed.push(displayName(target));
      }
      const last=index===chosen.length-1;
      await db.set({...packed(entries),readingTab:false,
        ...(last ? {startedAt:null,checking:null} : {nextAt:deadline})});
    }
    await setAlarm(nextTime(entries));
    await badge(entries);
    if (!entries.some(e=>e.error) && (hadError || !entries.some(e=>pending(e).length))) {
      await chrome.notifications.clear(NOTICE).catch(()=>{});
    }
    if (prefs.notify && (failed.length || added)) {
      const title = added ? '发现 '+added+' 篇可能漏收的论文' : '本次论文核对未完成';
      const message = failed.length ? failed.join('、')+' 的检查未完成，请点开扩展核对。' : '点击查看题名和署名，在 Google Scholar 中审核。';
      await alertUser(title,message);
    }
  } finally {checkingUsers.clear();running=false;}
}

async function wake() {
  const raw=await db.get(null);
  const entries=accounts(raw);
  const prefs=settings(raw.prefs);
  const due=[];
  let repaired=false;
  for (const entry of entries) {
    if (prefs.enabled && ((raw.startedAt && (!raw.checking || raw.checking===entry.target.user)) ||
      (!entry.due && !entry.snapshot) ||
      (entry.due && entry.due<=Date.now()))) due.push(entry.target.user);
    if (!prefs.enabled && entry.due!=null) {entry.due=null;repaired=true;}
    else if (prefs.enabled && !entry.due && entry.snapshot) {entry.due=nextWeek(prefs);repaired=true;}
  }
  if (due.length) {
    if (repaired) await db.set(packed(entries));
    return check(due);
  }
  const when=nextTime(entries);
  if (repaired || raw.startedAt || when!==raw.nextAt) await db.set({...packed(entries),startedAt:null,checking:null,readingTab:false});
  const alarm=await chrome.alarms.get(TIMER);
  if (alarm?.scheduledTime!==(when??undefined)) await setAlarm(when);
  await badge(entries);
}

async function edit(m) {
  const old=await db.get(null);
  const entries=accounts(old);
  if (m.op==='author') {
    const change=changeAuthor(old,m);
    const prefs=settings(old.prefs);
    const rows=change.entries;
    if (!prefs.enabled) for (const row of rows) row.due=null;
    await db.set({...packed(rows),selected:change.selected,ignoredByProfile:change.saved});
    await setAlarm(nextTime(rows));
    await badge(rows);
    if (!rows.some(e=>pending(e).length || e.error)) await chrome.notifications.clear(NOTICE).catch(()=>{});
    if (change.checkUser) serial(()=>check([change.checkUser]));
    return;
  }
  if (m.op==='settings') {
    const prefs=settings(m.prefs);
    const prev=settings(old.prefs);
    if (['day','time','enabled'].some(k=>prev[k]!==prefs[k])) {
      for (const entry of entries) entry.due=nextWeek(prefs);
    }
    await db.set({...packed(entries),prefs});
    await setAlarm(nextTime(entries));
    if (!prefs.notify) await chrome.notifications.clear(NOTICE).catch(()=>{});
    if (prefs.enabled && !prev.enabled) {
      const missing=entries.filter(e=>!e.snapshot).map(e=>e.target.user);
      if (missing.length) return check(missing);
    }
    return;
  }
  const entry=entries.find(e=>e.target.user===m.user);
  if (!entry || (m.op!=='select' && m.original!==accountKey(entry))) throw new Error('作者信息已变化，请重新查看。');
  if (m.op==='select') {
    await db.set({selected:entry.target.user});
    return;
  }
  const {snapshot}=entry;
  const bucket=m.op==='ignore'?'pending':'ignored';
  if (!snapshot || snapshot.queryKey!==accountKey(entry) ||
      !classify(snapshot)[bucket].some(p=>p.pmid===m.pmid)) {
    throw new Error('审核清单已变化，请重新查看。');
  }
  const ignored=new Set(snapshot.ignored);
  if (m.op==='ignore') ignored.add(m.pmid);
  else ignored.delete(m.pmid);
  snapshot.ignored=Array.from(ignored);
  await db.set({...packed(entries),ignoredByProfile:retainedIgnored(old,entries)});
  await badge(entries);
  if (!entries.some(e=>pending(e).length || e.error)) await chrome.notifications.clear(NOTICE).catch(()=>{});
}

// Keep all state transitions ordered, including a popup closing mid-check.
let queue = Promise.resolve();
function serial(job,replyHandlesError=false) {
  const out = queue.then(job);
  queue = out.catch(e => {
    if (!replyHandlesError) console.error('ScholarWatch', e);
  });
  return out;
}
chrome.runtime.onInstalled.addListener(() => serial(wake));
chrome.runtime.onStartup.addListener(() => serial(wake));
chrome.alarms.onAlarm.addListener(a => { if (a.name === TIMER) serial(wake); });
chrome.notifications.onClicked.addListener(id => {
  if (id !== NOTICE) return;
  chrome.tabs.create({url:chrome.runtime.getURL('popup.html?full')});
  chrome.notifications.clear(id);
});
chrome.runtime.onMessage.addListener((m,sender,respond) => {
  if (sender.id !== chrome.runtime.id || m?.to !== 'monitor') return;
  if (m.op === 'profileResult') { respond(receiveProfile(m,sender)); return; }
  if (sender.tab && !sender.url?.startsWith(chrome.runtime.getURL(''))) return;
  if (m.op === 'pulse') { respond(true); return; }
  if (!['check','ignore','restore','settings','author','select'].includes(m.op)) return;
  if (running && m.op === 'check' && (!m.user || checkingUsers.has(m.user))) { respond({ok:true}); return; }
  serial(() => m.op === 'check' ? check(m.user ? [m.user] : null) : edit(m),true)
    .then(() => respond({ok:true}),e => respond({error:String(e.message || e)}));
  return true;
});
// Recreate a missing alarm after browser maintenance or an update.
serial(wake);
