import {setupEditor} from './editor.mjs';
import {accounts,accountKey,pending} from './accounts.mjs';
import {displayName,profileLink,isTargetName,queryKey} from './identity.mjs';
import {classify, addLink} from './core.mjs';
import {settings,periodLabel} from './schedule.mjs';

const $ = id => document.getElementById(id);
const el = (tag, text='', cls='') => {
  const e = document.createElement(tag);
  e.className = cls;
  e.textContent = text;
  return e;
};
const external = (name,url,cls='') => {
  const a = el('a',name,url && cls);
  a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer';
  return a;
};
const fmt = date => new Intl.DateTimeFormat('zh-CN',{
  month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit', hourCycle:'h23'
}).format(new Date(date));
const full = new URLSearchParams(location.search).has('full');
if (full) document.body.classList.add('full');
const form = $('timing');
const fields = form.elements;
let kind='pending', current={}, saving=false, refreshing=false, lastNote, selectedEntry, currentTab='editor';
let onboarding=false;
const tabKinds=document.querySelectorAll('[data-kind]');
function note(text) {
  clearTimeout(lastNote);
  $('message').textContent = text;
  $('message').hidden = false;
  lastNote = setTimeout(()=>{ $('message').hidden = true; }, 4000);
}
function card(p, busy, entry) {
  const item = el('article');
  const published=p.onlineDate ? '在线 '+p.onlineDate+' · 卷期 '+p.pubdate : p.pubdate || p.year;
  const meta = el('div', [published, p.journal].filter(Boolean).join(' · '),'meta');
  item.append(meta, el('h3',p.title_display));
  if (kind !== 'matched') {
    const by = el('div','','authors');
    p.authors.forEach((author,i) => {
      if (i) by.append(', ');
      const ours = isTargetName(entry.target,author);
      by.append(el(ours?'strong':'span',author));
    });
    item.append(by);
    if (kind === 'pending') {
      if (p.stale) item.append(el('p','本次检索未返回这条旧记录，请先在 PubMed 核实。','caution'));
      if (!p.confirm_name || !p.confirm_unit) item.append(el('p','全名或本人单位未完全匹配，请核对署名。','caution'));
      if (p.near) item.append(el('p','请核对主页上的相近题名《'+p.near+'》','caution'));
    }
    if (p.affiliations.length) {
      const info=el('details');
      info.append(el('summary','署名单位'));
      for (const unit of p.affiliations) info.append(el('p',unit));
      item.append(info);
    }
  } else if (p.historical) item.append(el('p','历史记录曾匹配'));
  const refs = el('div','','refs');
  refs.append(external('PubMed '+p.pmid+' ↗','https://pubmed.ncbi.nlm.nih.gov/'+encodeURIComponent(p.pmid)+'/'));
  if (p.doi) refs.append(external('DOI ↗','https://doi.org/'+p.doi.split('/').map(encodeURIComponent).join('/')));
  item.append(refs);
  if (kind === 'pending' || kind === 'ignored') {
    const actions = el('div','','actions');
    const ignore = kind === 'pending';
    const btn = el('button',ignore?'忽略此篇':'恢复待审核');
    btn.disabled = busy;
    btn.addEventListener('click', async () => {
      const ok = await send({op:ignore?'ignore':'restore', pmid:p.pmid, user:entry.target.user, original:accountKey(entry)});
      if (ok) note(ignore?'已忽略，可从“已忽略”恢复':'已恢复到待审核');
    });
    actions.append(btn);
    if (ignore && !busy) actions.append(external('去 Scholar 审核 ↗',addLink(p.title_display,Date.now(),entry.target),'primary'));
    item.append(actions);
  }
  return item;
}
function show(state) {
  current = state;
  const entries=accounts(state);
  if (!entries.length) {
    if (!onboarding) {
      onboarding=true;
      selectedEntry=undefined;
      document.body.classList.add('onboarding');
      $('owner').removeAttribute('href');
      $('owner').textContent='ScholarWatch';
      $('options').hidden=false;
      $('intro').hidden=false;
      $('results').hidden=true;
      setSection('editor');
      editAuthor(null,0);
    }
    return;
  }
  if (onboarding) {
    onboarding=false;
    $('intro').hidden=true;
    document.body.classList.remove('onboarding');
    closeOptions();
  }
  const entry=entries.find(e=>e.target.user===state.selected) || entries[0];
  if (selectedEntry && selectedEntry.target.user!==entry.target.user) kind='pending';
  selectedEntry=entry;
  const {target,snapshot,error,due:nextAt}=entry;
  const busy=Boolean(state.startedAt);
  const checking=busy && (!state.checking || state.checking===target.user);
  const outdated=snapshot && snapshot.queryKey!==queryKey(target);
  $('periodText').textContent=periodLabel(target.period);
  $('owner').href=profileLink(target);
  $('owner').textContent=displayName(target)+' ↗';
  $('owner').title=displayName(target)+' · 打开 Scholar 主页';
  $('selectBar').hidden=entries.length<2;
  $('who').replaceChildren(...entries.map(e=>{
    const cnt=pending(e).length;
    const name=displayName(e.target);
    const duplicate=entries.some(other=>other!==e && displayName(other.target)===name);
    const option=el('option',name+(duplicate?' · '+e.target.user:'')+(e.error?' · 检查失败':cnt?' · 待审核 '+cnt:''));
    option.value=e.target.user;
    option.selected=e.target.user===target.user;
    return option;
  }));
  const prefs = settings(state.prefs);
  const groups = classify(snapshot);
  $('refresh').disabled = busy || saving || refreshing;
  $('refresh').querySelector('span').textContent = checking?'检查中':'立即检查';
  $('refresh').classList.toggle('busy',checking);
  for (const button of tabKinds) {
    const k = button.dataset.kind;
    button.setAttribute('aria-pressed', String(kind === k));
    button.querySelector('span').textContent = snapshot ? groups[k].length : '–';
  }
  const notices = (snapshot?.warnings ?? []).slice();
  if (outdated) notices.unshift('下方是修改前的结果，新条件核对成功后会替换。');
  if (snapshot?.source_count===0 && !outdated) notices.push('当前范围内未检索到论文，请核对发表时间、署名和单位。');
  if (error && !checking) notices.unshift('检查未完成。'+error+(snapshot && !outdated?' 下方保留上次结果。':''));
  $('error').hidden = !notices.length;
  $('error').textContent = notices.join(' ');
  $('summary').textContent = checking ? (state.readingTab ? '正在临时标签页读取 Scholar 题名…' : '正在比对 PubMed 和 Scholar 主页…') :
    snapshot ? snapshot.source+' 检索到 '+snapshot.source_count+' 条 · Scholar 主页 '+snapshot.profile_count+' 条'+(snapshot.viaTab?'（网页核对）':'') :
    error ? '尚无成功记录' : prefs.enabled ? '正在准备首次检查…' : '已暂停自动检查';
  const cards = groups[kind].map(p=>card(p,busy||outdated,entry));
  $('tip').hidden = !cards.length || kind !== 'pending';
  if (!cards.length && snapshot) cards.push(el('div',{
    pending: '当前没有待审核的论文', ignored: '没有已忽略的论文',
    correction: '没有勘误或撤稿通知', matched: '暂时没有匹配记录'
  }[kind],'empty'));
  $('list').replaceChildren(...cards);
  $('last').textContent = snapshot ? '上次成功  '+fmt(snapshot.checked_at) : '';
  $('next').textContent = !prefs.enabled ? '已暂停自动检查' : checking ? '正在更新清单' :
    nextAt ? ((entry.failures > 0 && entry.failures <= 3)?'下次重试  ':'下次检查  ') + fmt(nextAt) : '';
}
async function load() { show(await chrome.storage.local.get(null)); }
async function send(request,onError=note) {
  const check=request.op==='check';
  if (saving || (check && refreshing)) {onError('请等待上一次操作完成。');return false;}
  if (check) refreshing=true;
  else {saving=true;$('saveAuthor').disabled=true;$('saveTimer').disabled=true;}
  $('refresh').disabled=true;
  try {
    const reply = await chrome.runtime.sendMessage({to:'monitor',...request});
    if (!reply?.ok) throw new Error(reply?.error || '请稍后重试');
    return true;
  } catch (e) {
    onError(e.message);
    return false;
  } finally {
    if (check) refreshing=false;
    else {saving=false;$('saveAuthor').disabled=false;$('saveTimer').disabled=false;}
    await load();
  }
}
function setSection(section) {
  currentTab=section;
  for(const name of ['editor','timer']){
    $(name+'Tab').setAttribute('aria-pressed',String(name===section));
    $(name==='editor'?'editor':'timing').hidden=name!==section;
  }
}
function closeOptions(message){
  $('options').hidden=true;
  $('results').hidden=false;
  $('prefs').setAttribute('aria-expanded','false');
  if (typeof message==='string') {
    if (currentTab==='editor') {kind='pending';show(current);}
    note(message);
  }
}
const editAuthor=setupEditor({close:closeOptions,send});
function openOptions() {
  if (!selectedEntry) return;
  $('options').hidden=false;
  $('results').hidden=true;
  $('prefs').setAttribute('aria-expanded','true');
  setSection('editor');
  editAuthor(selectedEntry.target,accounts(current).length);
  const prefs = settings(current.prefs);
  fields.day.value = prefs.day;
  fields.time.value = prefs.time;
  fields.enabled.checked = prefs.enabled;
  fields.notify.checked = prefs.notify;
  updateCalendar();
}
function updateCalendar() {
  const paused=!fields.enabled.checked;
  $('calendar').hidden=paused;
  fields.time.disabled=paused;
  fields.day.disabled=paused;
  if (paused && !fields.time.value) fields.time.value=settings(current.prefs).time;
}
fields.enabled.onchange = updateCalendar;
$('changePeriod').onclick=()=>{
  openOptions();
  $('paperPeriod').open=true;
  $('editor').querySelector('.formBody').scrollTop=0;
};
$('prefs').onclick = () => $('options').hidden?openOptions():closeOptions();
$('editorTab').onclick=()=>setSection('editor');
$('timerTab').onclick=()=>setSection('timer');
$('cancel').onclick=()=>closeOptions();
$('who').onchange=async e=>{
  const target=e.currentTarget.value;
  if (!(await send({op:'select',user:target}))) await load();
};
form.onsubmit = async e => {
  e.preventDefault();
  try {
    const prefs = settings({enabled:fields.enabled.checked, day:Number(fields.day.value),
      time:fields.time.value, notify:fields.notify.checked});
    if (await send({op:'settings',prefs})) closeOptions('定时设置已保存');
  } catch(err) {note(err.message);}
};
$('refresh').onclick = () => send({op:'check',user:selectedEntry?.target.user});
for (const button of tabKinds) {
  button.onclick = () => {kind=button.dataset.kind; show(current);};
}
chrome.storage.onChanged.addListener((changes,area) => {if (area==='local') load();});
load();
