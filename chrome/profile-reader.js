// Capture the fragment at document_start. Only the worker knows whether this is its tab.
(() => {
  'use strict';
  if (window !== window.top) return;
  const page = new URL(window.location.href);
  const user = page.searchParams.get('user');
  const token = /^#sw-review-([0-9a-f]{32})$/.exec(page.hash)?.[1];
  const base = 'https://scholar.google.com/citations?user=' + user + '&hl=zh-CN&pagesize=100&sortby=pubdate';
  if (!token || !/^[A-Za-z0-9_-]{12}$/.test(user) || page.href !== base + page.hash) return;

  function readProfile() {
    const owner = document.querySelector('#gsc_prf_in')?.textContent.trim();
    if (!owner) return {error: '未能核实 Scholar 主页姓名，请检查是否需要登录或完成网页验证。'};
    const titles = [];
    for (const link of document.querySelectorAll('a.gsc_a_at')) {
      const href = link.getAttribute('href');
      // Fragment-only and empty hrefs must not inherit the requested user ID.
      const url = href && new URL(href, page.origin);
      const ids = url && url.searchParams.getAll('user');
      if (!url || url.origin !== page.origin || url.pathname !== '/citations' || url.username || url.password
          || ids.length !== 1 || ids[0] !== user) {
        return {error: 'Scholar 论文链接或档案编号不符，请检查个人主页。'};
      }
      const title = link.textContent.replace(/\s+/g, ' ').trim();
      if (!title) return {error: 'Scholar 返回了空题名，请稍后重试。'};
      titles.push(title);
    }
    const counts = document.querySelector('#gsc_a_nn')?.textContent.match(/\d+/g) || [];
    const more = document.querySelector('#gsc_bpf_more');
    const limited = !!more && !more.hasAttribute('disabled');
    if (!titles.length && !limited && !document.querySelector('.gsc_a_tr')) {
      const list = document.querySelector('#gsc_a_b');
      const zero = ['0', '0-0', '1-0'].includes(counts.join('-'));
      const emptyText = /\bno (?:articles|publications)\b|(?:暂无|没有|尚无|未找到)(?:任何|可显示的|已发表的)?(?:文章|论文|出版物)/i;
      if ((zero && (more || list)) || (!counts.length && emptyText.test(list?.textContent || ''))) {
        return {data: {owner, titles, limited: false}};
      }
    }
    if (!more || !titles.length || titles.length > 100 || counts.length < 2 ||
        counts[0] !== '1' || +counts.at(-1) !== titles.length) {
      return {error: 'Scholar 主页条目数不完整或页面结构已改变，请稍后重试。'};
    }
    if (limited && titles.length < 100) {
      return {error: 'Scholar 只返回了部分记录，暂时无法可靠比对。'};
    }
    return {data: {owner, titles, limited}};
  }

  const header = {to:'monitor', op:'profileResult', token};
  function report() {
    // Scholar can remove the initial fragment during page setup.
    if (![page.href, base].includes(window.location.href)) return;
    let result;
    try {
      result = readProfile();
    } catch {
      result = {error: '无法解析 Scholar 主页，请检查网页是否正常显示。'};
    }
    chrome.runtime.sendMessage({...header, ...result}).catch(() => {});
  }
  chrome.runtime.sendMessage({...header, verify:true}).then(verified => {
    if (verified !== true) return;
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', report, {once:true});
    } else report();
  }).catch(() => {});
})();
