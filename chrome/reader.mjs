import { fetchAll } from './sources.mjs';

// Only this offscreen document parses XML and HTML. It never renders remote markup.
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.to !== 'reader' || sender.id !== chrome.runtime.id || message.op !== 'collect') return;
  // Some requests outlast the idle timeout. Only signal while an actual job is running.
  const pulse = setInterval(() => {
    chrome.runtime.sendMessage({to:'monitor', op:'pulse'}).catch(() => {});
  }, 15000);
  fetchAll({allowProfileTab:true,target:message.target,range:message.range}).then(data => respond({data}), error => respond({error: String(error.message || error)}))
    .finally(() => clearInterval(pulse));
  return true;
});
