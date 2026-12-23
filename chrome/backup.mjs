import {identity, profilePage, ownerMatches} from './identity.mjs';
const ORIGIN_PATTERN = 'https://scholar.google.com/*';
const TAB_TIMEOUT = 25000;
const HINT = '请在 Chrome 扩展详情中允许 ScholarWatch 访问 scholar.google.com，再点“立即检查”。';
let request = null;

// Never ask for broader permissions or modify Chrome settings.
export async function checkAccess() {
  if (!await chrome.permissions.contains({origins:[ORIGIN_PATTERN]})) throw new Error(HINT);
}

function validPage(url, base, token) {
  return url === base || url === base + '#sw-review-' + token;
}

// Resolve only messages from the exact tab this worker created, not other Scholar pages.
export function receiveProfile(m, sender) {
  const r = request;
  if (!r?.resolve || sender?.id !== chrome.runtime.id || sender.frameId !== 0 ||
      sender.tab?.id !== r.id || m?.token !== r.token || !validPage(sender.url, r.base, r.token)) return false;
  // A syntactically valid fragment alone never authorizes a read of the page.
  if (m.verify === true) return true;
  if (m.error) {
    r.reject(new Error(String(m.error).slice(0,160)));
  } else if (typeof m.data?.owner !== 'string' || !m.data.owner.trim() ||
      !ownerMatches(r.config, m.data.owner)) {
    r.reject(new Error('Scholar 主页姓名与当前作者不符，请核对作者设置。'));
  } else if (!Array.isArray(m.data.titles) || m.data.titles.length > 100 ||
      m.data.titles.some(t=>typeof t !== 'string' || !t.trim() || t.length > 5000) ||
      typeof m.data.limited !== 'boolean' || (m.data.limited && m.data.titles.length !== 100)) {
    r.reject(new Error('主页未返回完整论文题名。'));
  } else {
    r.resolve({titles:m.data.titles, limited:m.data.limited});
  }
  return true;
}

export async function readInTab(timeout=TAB_TIMEOUT, target=undefined) {
  if (request) throw new Error('正在读取 Scholar 主页');
  const config = identity(target);
  const base = profilePage(config);
  const token = crypto.randomUUID().replaceAll('-','');
  const url = base + '#sw-review-' + token;
  let tab, timer;
  const removed = id => {
    if (id===tab.id) request?.reject?.(new Error('核对过程中主页已关闭。'));
  };
  let success = false;
  request = {token, base, config};
  try {
    tab = await chrome.tabs.create({active:false,url});
    if (!Number.isInteger(tab?.id)) throw new Error('无法打开 Scholar 主页');
    chrome.tabs.onRemoved.addListener(removed);
    const result = await new Promise((resolve,reject) => {
      Object.assign(request, {id:tab.id,resolve,reject});
      timer = setTimeout(() => reject(new Error('备用主页未返回题名，请检查 Scholar 是否能打开或需要网页验证。')),timeout);
    });
    success = true;
    return result;
  } finally {
    request = null;
    clearTimeout(timer);
    if (Number.isInteger(tab?.id)) {
      chrome.tabs.onRemoved.removeListener(removed);
      // Never close a user's own tab, a redirected login/challenge or an active page.
      const current = await chrome.tabs.get(tab.id).catch(() => null);
      if (current && !current.active && !current.pinned && !current.pendingUrl &&
          (current.url === url || (success && current.url === base))) {
        await chrome.tabs.remove(tab.id).catch(()=>{});
      }
    }
  }
}
