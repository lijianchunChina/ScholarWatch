import {identity,displayName,profileId,profileLink,queryKey,isTargetName} from './identity.mjs';
import {DEFAULT_PERIOD,localDay,publicationRange,periodLabel} from './schedule.mjs';
const $=id=>document.getElementById(id);

function readPeriod() {
  const mode=$('endMode').value;
  const period={from:$('fromDate').value,to:mode==='fixed'?$('toDate').value:mode};
  publicationRange(period);
  return period;
}
function showPeriod(period=DEFAULT_PERIOD) {
  $('fromDate').value=period.from;
  const fixed=!['today','nextYear'].includes(period.to);
  $('endMode').value=fixed?'fixed':period.to;
  $('toDate').value=fixed?period.to:localDay();
}
function previewPeriod() {
  const fixed=$('endMode').value==='fixed';
  $('fixedEnd').hidden=!fixed;
  $('toDate').disabled=!fixed;
  const preview=$('datePreview');
  try {
    const period=readPeriod();
    const {from,to}=publicationRange(period);
    $('periodBrief').textContent=periodLabel(period);
    preview.textContent=from+' 至 '+to+'，含首尾两天。';
    preview.classList.remove('invalid');
  } catch(e) {
    $('periodBrief').textContent='请检查日期';
    preview.textContent=e.message;
    preview.classList.add('invalid');
  }
}

function field(label, value, maxLength) {
  const input=document.createElement('input');
  input.type='text';
  input.placeholder=label;
  input.setAttribute('aria-label',label);
  input.value=value;
  input.spellcheck=false;
  input.maxLength=maxLength;
  return input;
}
function insertRow(group,inputs,focus=false) {
  const block=$(group), row=document.createElement('div');
  row.className=group==='names'?'nameRow':'unitRow';
  const remove=document.createElement('button');
  remove.type='button';
  remove.className='remove';
  remove.textContent='×';
  remove.setAttribute('aria-label',group==='names'?'移除这组署名':'移除这个单位');
  remove.title=remove.getAttribute('aria-label');
  remove.onclick=()=>{
    if (block.childElementCount===1) {
      for(const input of inputs) input.value='';
      inputs[0].focus();
    } else row.remove();
    block.dispatchEvent(new Event('input',{bubbles:true}));
  };
  row.append(...inputs,remove);
  block.append(row);
  if (focus) inputs[0].focus();
}
function addName({given='',family=''}={},focus=false) {
  insertRow('names',[field('名',given,80),field('姓',family,80)],focus);
}
function addUnit(value='',focus=false) {
  insertRow('units',[field('英文单位名称',value,240)],focus);
}
function getTarget() {
  const names=[...$('names').children].map(row=>{
    const [first,last]=row.querySelectorAll('input');
    return {given:first.value.trim(),family:last.value.trim()};
  }).filter(n=>n.given||n.family);
  const units=[...$('units').querySelectorAll('input')].map(n=>n.value.trim());
  return identity({user:$('profile').value,names,units,owner:$('alternate').value,period:readPeriod()});
}
export function setupEditor({close,send}) {
  let original, adding, count;
  const editor=$('editor');
  function error(text='') {
    $('validation').hidden=!text;
    $('validation').textContent=text;
  }
  function preview() {
    error();
    previewPeriod();
    let id, hint='';
    try {id=profileId($('profile').value);} catch {}
    $('viewProfile').hidden=!id;
    if (id) $('viewProfile').href=profileLink({user:id});
    if (!adding && id && id!==original.user) {
      hint='保存后将改为监测新的主页。如需同时保留原作者，请用“新增作者”。';
    } else if (!adding && id===original.user) {
      try {
        const target=getTarget();
        if (!isTargetName(target,displayName(original)) && !target.owner) {
          hint='如果更换了作者，请一并修改主页链接。仅更改署名时可填写主页显示名。';
        }
      } catch {}
    }
    const showingHint=hint && $('changeHint').hidden;
    $('changeHint').textContent=hint;
    $('changeHint').hidden=!hint;
    if (showingHint && editor.contains(document.activeElement)) {
      document.activeElement.scrollIntoView?.({block:'nearest'});
    }
    if (!adding) {
      let unchanged=false;
      try {unchanged=queryKey(original)===queryKey(getTarget());} catch {}
      $('saveAuthor').textContent=unchanged?'保存设置':'保存并检查';
    }
  }
  function populate(add) {
    adding=add;
    $('paperPeriod').open=false;
    showPeriod(add ? DEFAULT_PERIOD : original.period);
    $('authorHeading').textContent=adding && count?'新增作者':'论文署名';
    $('newAuthor').hidden=!count;
    $('exitEditor').hidden=!count;
    $('openSetup').hidden=!!count;
    $('newAuthor').textContent=adding?'返回当前作者':'＋ 新增作者';
    $('removeAuthor').hidden=adding || count<=1;
    $('removePrompt').hidden=true;
    $('names').replaceChildren();
    $('units').replaceChildren();
    if (add) {addName();addUnit();}
    else {
      original.names.forEach(n=>addName(n));
      (original.units.length?original.units:['']).forEach(unit=>addUnit(unit));
    }
    $('profile').value=add?'':original.user;
    $('alternate').value=add?'':original.owner;
    $('advanced').open=Boolean($('alternate').value);
    $('saveAuthor').textContent=add?'添加并检查':'保存设置';
    editor.querySelector('.formBody').scrollTop=0;
    preview();
  }
  const preset=period=>{showPeriod(period);preview();};
  $('since2020').onclick=()=>preset({from:'2020-01-01',to:'today'});
  $('sinceJanuary').onclick=()=>preset({from:localDay().slice(0,4)+'-01-01',to:'today'});
  $('resetPeriod').onclick=()=>preset(DEFAULT_PERIOD);
  $('endMode').onchange=preview;
  $('moreNames').onclick=()=>addName({},true);
  $('moreUnits').onclick=()=>addUnit('',true);
  $('newAuthor').onclick=()=>populate(!adding);
  $('removeAuthor').onclick=()=>{
    $('removePrompt').hidden=false;
    $('removeAuthor').hidden=true;
    $('keepAuthor').focus();
  };
  $('keepAuthor').onclick=()=>{$('removeAuthor').hidden=false;$('removePrompt').hidden=true;};
  editor.oninput=preview;
  $('exitEditor').onclick=close;
  async function commit(action,target) {
    const scope=original ? {user:original.user,original:queryKey(original)} : {};
    const changed=action==='add'||(target && scope.original!==queryKey(target));
    const ok=await send({op:'author',action,...scope,target}, error);
    if (ok) close(action==='remove'?'已移除该作者':changed?'已保存，正在重新检查':'作者设置已保存');
  }
  $('confirmRemove').onclick=()=>commit('remove');
  editor.onsubmit=async event=>{
    event.preventDefault();
    error();
    try {readPeriod();}
    catch(e) {
      $('paperPeriod').open=true;
      editor.querySelector('.formBody').scrollTop=0;
      error(e.message);return;
    }
    try {await commit(adding?'add':'edit',getTarget());}
    catch(e){error(e.message);}
  };
  return (target,total)=>{original=target;count=total;populate(!count);};
}
