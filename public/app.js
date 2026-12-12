const $ = selector => document.querySelector(selector);
const welcome = $('#welcome');
const conversation = $('#conversation');
const form = $('#chatForm');
const promptBox = $('#prompt');
const fileInput = $('#fileInput');
fileInput.accept = '.pdf,.docx,.pptx,.xlsx,.csv,.txt,.log,.md,.html,.htm,.xml,.json,.rtf,.png,.jpg,.jpeg,.webp,.gif';
const fileChips = $('#fileChips');
const settings = $('#settingsDialog');
const apiKeyInput = $('#apiKey');
const messages = [];
let currentChatId = null;
let currentChatCreatedAt = null;
let chatSaveQueue = Promise.resolve();
let selectedProject = null;
let knownProjects = [];
let activeProjectId = localStorage.getItem('tony-active-project') || null;
if (!sessionStorage.getItem('tony-provider') || sessionStorage.getItem('tony-provider') === 'gemini') {
  sessionStorage.setItem('tony-provider', 'groq');
}
let attachedFiles = [];
let busy = false;
let toastTimer;
let voiceReplyRequested = false;
let activeRecognition = null;
let wakeEnabled = localStorage.getItem('tony-wake-enabled') === 'true';
let wakeRecognition = null;
let wakeStream = null;
let wakeAudioContext = null;
let wakeAnalyser = null;
let wakeMonitorTimer = null;
let wakeRestartTimer = null;
let lastClapAt = 0;

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const button = $('#themeToggle');
  const dark = theme === 'dark';
  button.textContent = dark ? '☀' : '☾';
  button.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
  button.setAttribute('aria-label', button.title);
}
setTheme(localStorage.getItem('tony-theme') || 'dark');
$('#themeToggle').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('tony-theme', next);
  setTheme(next);
});

function toast(message) {
  const element = $('#toast');
  element.textContent = message;
  element.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => element.classList.remove('show'), 3200);
}

function openSettings() {
  if (!settings.open) settings.showModal();
  $('#provider').value = sessionStorage.getItem('tony-provider') || 'groq';
  updateProviderFields();
}

$('#settingsOpen').addEventListener('click', openSettings);
$('#settingsButton').addEventListener('click', openSettings);
function updateProviderFields() {
  const provider = $('#provider').value;
  const details = {
    groq: ['Groq API key', 'Create a free-tier key in the Groq Console. Free quotas apply; GPT-OSS can browse the web.', 'Paste Groq API key'],
    gemini: ['Gemini API key', 'Google Gemini quotas apply. Google Search may require a billed project tier.', 'Paste Gemini API key'],
    openai: ['OpenAI API key', 'OpenAI API usage is billed separately and needs available API credits.', 'sk-…']
  }[provider];
  $('#apiKeyLabel').textContent = details[0];
  $('#providerHelp').textContent = details[1];
  apiKeyInput.placeholder = details[2];
  apiKeyInput.value = sessionStorage.getItem(`tony-${provider}-key`) || '';
}
$('#provider').addEventListener('change', updateProviderFields);
$('#toggleKey').addEventListener('click', event => {
  apiKeyInput.type = apiKeyInput.type === 'password' ? 'text' : 'password';
  event.currentTarget.textContent = apiKeyInput.type === 'password' ? 'Show' : 'Hide';
});
$('#saveSettings').addEventListener('click', event => {
  event.preventDefault();
  const provider = $('#provider').value;
  const key = apiKeyInput.value.trim();
  sessionStorage.setItem('tony-provider', provider);
  if (key) sessionStorage.setItem(`tony-${provider}-key`, key);
  else sessionStorage.removeItem(`tony-${provider}-key`);
  settings.close();
  toast('Settings saved for this browser session.');
});

const appsDialog = $('#appsDialog');
async function refreshGmailStatus() {
  const status = $('#gmailStatus');
  const connect = $('#gmailConnect');
  const disconnect = $('#gmailDisconnect');
  try {
    const response = await fetch('/api/gmail/status');
    const result = await response.json();
    if (!result.configured) {
      status.textContent = 'Needs Google OAuth desktop credentials in your local .env file.';
      connect.disabled = true;
      disconnect.classList.add('hidden');
      return;
    }
    status.textContent = result.connected ? 'Connected · read-only Gmail access' : 'Not connected. Google will ask you to approve read-only access.';
    connect.disabled = result.connected;
    disconnect.classList.toggle('hidden', !result.connected);
  } catch {
    status.textContent = 'Gmail integration status is unavailable.';
  }
}
function storedApps() {
  try {
    const value = JSON.parse(localStorage.getItem('tony-apps') || '[]');
    return Array.isArray(value) ? value.filter(app => app && typeof app.name === 'string' && typeof app.url === 'string') : [];
  } catch { return []; }
}
function renderApps() {
  const list = $('#sourceList');
  list.replaceChildren();
  const active = storedApps().filter(app => app.enabled);
  active.forEach(app => {
    const link = document.createElement('a');
    link.className = 'source-item';
    link.href = app.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    const icon = document.createElement('span');
    icon.className = 'source-dot custom-source';
    icon.textContent = app.name.trim().slice(0, 1).toUpperCase();
    const name = document.createElement('span');
    name.className = 'source-name';
    name.textContent = app.name;
    const state = document.createElement('span');
    state.className = 'source-state';
    state.textContent = 'Open';
    link.append(icon, name, state);
    list.append(link);
  });
  const empty = document.createElement('p');
  empty.className = 'apps-empty';
  empty.textContent = active.length ? '' : 'Add your own shortcuts';
  list.append(empty);
}
function requestedSiteName(text) {
  const match = text.trim().match(/^(?:please\s+)?(?:open|launch|visit|go to|navigate to)\s+(?:the\s+)?(.+?)[.!?]*$/i);
  return match?.[1]?.trim().toLowerCase() || '';
}
function requestedWebAction(text) {
  const value = text.trim();
  let match = value.match(/^(?:please\s+)?(?:search|look\s+up)\s+(?:wikipedia\s+for\s+)?(.+?)\s+(?:in|on)\s+wikipedia[.!?]*$/i)
    || value.match(/^(?:please\s+)?(?:search|look\s+up)\s+wikipedia\s+for\s+(.+?)[.!?]*$/i);
  if (match?.[1]) {
    const query = match[1].trim();
    return { name: 'Wikipedia', url: `https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(query)}`, message: `Searching Wikipedia for “${query}”.` };
  }

  match = value.match(/^(?:please\s+)?(?:play|find|search\s+for)\s+(.+?)\s+(?:on|in)\s+spotify[.!?]*$/i);
  if (match?.[1]) {
    const query = match[1].trim();
    return { name: 'Spotify', url: `https://open.spotify.com/search/${encodeURIComponent(query)}`, message: `Opening Spotify results for “${query}”. Choose a result and press play; Tony does not control playback or your Spotify account.` };
  }

  match = value.match(/^(?:please\s+)?(?:open|start)\s+(?:a\s+)?(?:whatsapp\s+)?(?:chat|conversation)\s+(?:with|for)\s+(.+?)[.!?]*$/i)
    || value.match(/^(?:please\s+)?(?:open|start)\s+whatsapp\s+(?:chat|conversation)\s+(?:with|for)\s+(.+?)[.!?]*$/i);
  if (match?.[1]) {
    const target = match[1].trim();
    const digits = target.replace(/[^\d]/g, '');
    if (/^[+\d(][\d\s().+-]*$/.test(target) && digits.length >= 7 && digits.length <= 15) {
      return { name: 'WhatsApp chat', url: `https://wa.me/${digits}`, message: `Opening the WhatsApp chat for ${target}. WhatsApp may ask you to sign in or confirm the chat.` };
    }
    return { name: 'WhatsApp Web', url: 'https://web.whatsapp.com/', message: `Opening WhatsApp Web. Find “${target}” in WhatsApp’s chat list or search. Tony cannot look up private contacts by name.` };
  }
  return null;
}
function findRequestedSite(text) {
  const requested = requestedSiteName(text).replace(/^www\./, '').replace(/\/$/, '');
  if (!requested) return null;
  const apps = storedApps().filter(app => app.enabled).map(app => ({ name: app.name, url: app.url }));
  apps.push(
    { name: 'Gmail', url: 'https://mail.google.com/' },
    { name: 'Spotify', url: 'https://open.spotify.com/' },
    { name: 'Wikipedia', url: 'https://www.wikipedia.org/' },
    { name: 'WhatsApp', url: 'https://web.whatsapp.com/' }
  );
  const candidates = apps.map(app => {
    try {
      const url = new URL(app.url);
      if (!['http:', 'https:'].includes(url.protocol)) return null;
      const name = app.name.toLowerCase();
      const host = url.hostname.toLowerCase().replace(/^www\./, '');
      const score = requested === name ? 3 : requested === host ? 3 : requested.includes(name) || name.includes(requested) || requested.includes(host) ? 2 : 0;
      return score ? { ...app, url: url.href, score } : null;
    } catch { return null; }
  }).filter(Boolean).sort((a, b) => b.score - a.score);
  return candidates[0] || null;
}
function renderAppChoices() {
  const choices = $('#appChoices');
  choices.replaceChildren();
  storedApps().forEach((app, index) => {
    const row = document.createElement('div');
    row.className = 'app-choice';
    const label = document.createElement('label');
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.checked = Boolean(app.enabled);
    check.dataset.index = String(index);
    const name = document.createElement('span');
    name.textContent = `${app.name} · ${app.url}`;
    label.append(check, name);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'remove-app';
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', `Remove ${app.name}`);
    remove.addEventListener('click', () => {
      const apps = storedApps();
      apps.splice(index, 1);
      localStorage.setItem('tony-apps', JSON.stringify(apps));
      renderAppChoices();
      renderApps();
    });
    row.append(label, remove);
    choices.append(row);
  });
}
$('#manageApps').addEventListener('click', () => { renderAppChoices(); appsDialog.showModal(); refreshGmailStatus(); });
$('#gmailConnect').addEventListener('click', async () => {
  const button = $('#gmailConnect');
  button.disabled = true;
  const popup = window.open('about:blank', 'tony-gmail-consent', 'popup,width=560,height=720');
  try {
    const response = await fetch('/api/gmail/connect', { method: 'POST' });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not start Gmail sign-in.');
    if (popup) popup.location.href = result.url;
    else window.location.href = result.url;
    $('#gmailStatus').textContent = 'Approve access in Google, then Tony will update this status.';
    const poll = setInterval(refreshGmailStatus, 2500);
    setTimeout(() => clearInterval(poll), 5 * 60 * 1000);
  } catch (error) {
    if (popup) popup.close();
    toast(error.message);
    button.disabled = false;
  }
});
$('#gmailDisconnect').addEventListener('click', async () => {
  try {
    const response = await fetch('/api/gmail/disconnect', { method: 'POST' });
    if (!response.ok) throw new Error('Could not disconnect Gmail.');
    await refreshGmailStatus();
    toast('Gmail access removed from Tony.');
  } catch (error) { toast(error.message); }
});
$('#addApp').addEventListener('click', () => {
  const name = $('#appName').value.trim();
  let url;
  try { url = new URL($('#appUrl').value.trim()); } catch { toast('Enter a full website address starting with https://.'); return; }
  if (!name) { toast('Enter an app or site name.'); return; }
  if (!['https:', 'http:'].includes(url.protocol)) { toast('Use an http or https site address.'); return; }
  const apps = storedApps();
  if (apps.some(app => app.url === url.href || app.name.toLowerCase() === name.toLowerCase())) { toast('That app or site is already in your list.'); return; }
  apps.push({ name, url: url.href, enabled: true });
  localStorage.setItem('tony-apps', JSON.stringify(apps));
  $('#appName').value = '';
  $('#appUrl').value = '';
  renderAppChoices();
  renderApps();
});
$('#saveApps').addEventListener('click', () => {
  const apps = storedApps();
  $('#appChoices').querySelectorAll('input[type="checkbox"]').forEach(check => {
    if (apps[Number(check.dataset.index)]) apps[Number(check.dataset.index)].enabled = check.checked;
  });
  localStorage.setItem('tony-apps', JSON.stringify(apps));
  renderApps();
  appsDialog.close();
  toast('Your app shortcuts are saved.');
});
$('#appsClose').addEventListener('click', () => appsDialog.close());
renderApps();

const projectsDialog = $('#projectsDialog');
const projectDetailDialog = $('#projectDetailDialog');
function renderActiveProject() {
  const project = knownProjects.find(item => item.id === activeProjectId);
  if (!project) {
    activeProjectId = null;
    localStorage.removeItem('tony-active-project');
    $('#activeProjectBar').classList.add('hidden');
    return;
  }
  $('#activeProjectName').textContent = project.name;
  $('#activeProjectBar').classList.remove('hidden');
}
function renderProjectList() {
  const list = $('#projectList');
  list.replaceChildren();
  knownProjects.slice(0, 12).forEach(project => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `folder-entry${project.id === activeProjectId ? ' selected' : ''}`;
    button.textContent = project.name;
    button.title = `${project.name} · ${project.files.length} files`;
    button.addEventListener('click', () => openProject(project.id));
    list.append(button);
  });
  if (!knownProjects.length) {
    const empty = document.createElement('p');
    empty.className = 'folder-empty';
    empty.textContent = 'Create a project to keep files together';
    list.append(empty);
  }
  renderActiveProject();
}
async function refreshProjects() {
  try {
    const response = await fetch('/api/projects');
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not load projects.');
    knownProjects = result;
    renderProjectList();
    renderProjectChoices();
  } catch { /* Projects remain usable once the local server is back. */ }
}
function renderProjectChoices() {
  const list = $('#projectChoices');
  if (!list) return;
  list.replaceChildren();
  knownProjects.forEach(project => {
    const row = document.createElement('div');
    row.className = 'project-choice';
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'project-choice-open';
    open.textContent = project.name;
    const count = document.createElement('small');
    count.textContent = `${project.files.length} files`;
    open.append(count);
    open.addEventListener('click', () => openProject(project.id));
    row.append(open);
    list.append(row);
  });
  if (!knownProjects.length) {
    const empty = document.createElement('p');
    empty.className = 'folder-empty';
    empty.textContent = 'No projects yet. Create one above.';
    list.append(empty);
  }
}
async function openProject(id) {
  try {
    const response = await fetch(`/api/projects/${encodeURIComponent(id)}`);
    const project = await response.json();
    if (!response.ok) throw new Error(project.error || 'Could not open project.');
    selectedProject = project;
    $('#projectDetailName').textContent = project.name;
    renderProjectFiles();
    if (projectsDialog.open) projectsDialog.close();
    projectDetailDialog.showModal();
  } catch (error) { toast(error.message); }
}
async function refreshSelectedProject() {
  if (!selectedProject) return;
  try {
    const response = await fetch(`/api/projects/${encodeURIComponent(selectedProject.id)}`);
    const project = await response.json();
    if (!response.ok) throw new Error(project.error || 'Could not refresh project.');
    selectedProject = project;
    $('#projectDetailName').textContent = project.name;
    renderProjectFiles();
    await refreshProjects();
  } catch (error) { toast(error.message); }
}
function readableSize(bytes) {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
function renderProjectFiles() {
  const list = $('#projectFiles');
  list.replaceChildren();
  (selectedProject?.files || []).forEach(file => {
    const row = document.createElement('div');
    row.className = 'project-file';
    const details = document.createElement('div');
    details.className = 'project-file-details';
    const name = document.createElement('strong');
    name.textContent = file.name;
    const size = document.createElement('small');
    size.textContent = readableSize(file.size);
    details.append(name, size);
    const actions = document.createElement('div');
    actions.className = 'project-file-actions';
    const attach = document.createElement('button');
    attach.type = 'button';
    attach.className = 'add-app-button';
    attach.textContent = 'Add to chat';
    attach.addEventListener('click', () => attachProjectFile(file));
    const download = document.createElement('a');
    download.className = 'project-download';
    download.href = `/api/projects/${encodeURIComponent(selectedProject.id)}/files/${encodeURIComponent(file.id)}`;
    download.textContent = 'Download';
    download.setAttribute('aria-label', `Download ${file.name}`);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'remove-app';
    remove.textContent = 'Remove';
    remove.addEventListener('click', () => removeProjectFile(file));
    actions.append(attach, download, remove);
    row.append(details, actions);
    list.append(row);
  });
  if (!selectedProject?.files.length) {
    const empty = document.createElement('p');
    empty.className = 'folder-empty';
    empty.textContent = 'This project has no files yet.';
    list.append(empty);
  }
}
function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    reader.readAsDataURL(file);
  });
}
$('#manageProjects').addEventListener('click', () => { renderProjectChoices(); projectsDialog.showModal(); refreshProjects(); });
$('#projectsClose').addEventListener('click', () => projectsDialog.close());
$('#createProject').addEventListener('click', async () => {
  const name = $('#projectName').value.trim();
  if (!name) { toast('Enter a project name.'); return; }
  try {
    const response = await fetch('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
    const project = await response.json();
    if (!response.ok) throw new Error(project.error || 'Could not create project.');
    $('#projectName').value = '';
    await refreshProjects();
    openProject(project.id);
  } catch (error) { toast(error.message); }
});
$('#uploadProjectFiles').addEventListener('click', () => $('#projectFileInput').click());
$('#projectFileInput').addEventListener('change', async () => {
  const files = Array.from($('#projectFileInput').files);
  $('#projectFileInput').value = '';
  if (!selectedProject || !files.length) return;
  let uploaded = 0;
  for (const [index, file] of files.entries()) {
    if (file.size > 10 * 1024 * 1024) { toast(`${file.name} is over the 10 MB per-file limit.`); continue; }
    try {
      const data = await fileToDataUrl(file);
      const response = await fetch(`/api/projects/${encodeURIComponent(selectedProject.id)}/files`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: file.name, data })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || `Could not add ${file.name}.`);
      uploaded += 1;
      $('#uploadProjectFiles').textContent = `Adding files (${index + 1}/${files.length})…`;
    } catch (error) { toast(error.message); }
  }
  $('#uploadProjectFiles').textContent = 'Add files to project';
  await refreshSelectedProject();
  toast(`Added ${uploaded} of ${files.length} selected file(s).`);
});
async function attachProjectFile(file) {
  if (attachedFiles.length >= 4) { toast('A chat message can include up to 4 files.'); return; }
  if (attachedFiles.reduce((sum, item) => sum + item.size, 0) + file.size > 16 * 1024 * 1024) { toast('Chat attachments can total up to 16 MB.'); return; }
  if (attachedFiles.some(item => item.name === file.name)) { toast('That file is already attached to this message.'); return; }
  try {
    const response = await fetch(`/api/projects/${encodeURIComponent(selectedProject.id)}/files/${encodeURIComponent(file.id)}`);
    if (!response.ok) throw new Error('Could not load this project file.');
    const data = await fileToDataUrl(new File([await response.blob()], file.name));
    attachedFiles.push({ name: file.name, data, size: file.size });
    activeProjectId = selectedProject.id;
    localStorage.setItem('tony-active-project', activeProjectId);
    renderFiles();
    renderProjectList();
    toast(`${file.name} added to the next chat message.`);
  } catch (error) { toast(error.message); }
}
async function removeProjectFile(file) {
  if (!selectedProject) return;
  try {
    const response = await fetch(`/api/projects/${encodeURIComponent(selectedProject.id)}/files/${encodeURIComponent(file.id)}`, { method: 'DELETE' });
    if (!response.ok) throw new Error('Could not remove this project file.');
    await refreshSelectedProject();
  } catch (error) { toast(error.message); }
}
$('#useProject').addEventListener('click', () => {
  if (!selectedProject) return;
  activeProjectId = selectedProject.id;
  localStorage.setItem('tony-active-project', activeProjectId);
  renderProjectList();
  projectDetailDialog.close();
  toast('Project selected. Attach files from its folder when you want Tony to analyze them.');
});
$('#clearProject').addEventListener('click', () => {
  activeProjectId = null;
  localStorage.removeItem('tony-active-project');
  renderProjectList();
});
$('#deleteProject').addEventListener('click', async () => {
  if (!selectedProject || !confirm(`Delete project “${selectedProject.name}” and all its stored files?`)) return;
  const id = selectedProject.id;
  try {
    const response = await fetch(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!response.ok) throw new Error('Could not delete this project.');
    if (activeProjectId === id) { activeProjectId = null; localStorage.removeItem('tony-active-project'); }
    selectedProject = null;
    projectDetailDialog.close();
    await refreshProjects();
    toast('Project and its files deleted.');
  } catch (error) { toast(error.message); }
});
$('#projectDetailClose').addEventListener('click', () => projectDetailDialog.close());
$('#projectDetailDialog').addEventListener('close', () => { selectedProject = null; });
$('#projectsDialog').addEventListener('close', () => refreshProjects());

function renderFiles() {
  fileChips.replaceChildren();
  attachedFiles.forEach((file, index) => {
    const chip = document.createElement('span');
    chip.className = 'file-chip';
    chip.textContent = `${file.name} `;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.setAttribute('aria-label', `Remove ${file.name}`);
    remove.textContent = '×';
    remove.addEventListener('click', () => { attachedFiles.splice(index, 1); renderFiles(); });
    chip.append(remove);
    fileChips.append(chip);
  });
  $('#fileCount').textContent = attachedFiles.length;
}

$('#attachButton').addEventListener('click', () => fileInput.click());
$('#documentsNav').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', async () => {
  const remaining = 4 - attachedFiles.length;
  if (fileInput.files.length > remaining) toast('You can attach up to 4 files per message.');
  for (const file of Array.from(fileInput.files).slice(0, Math.max(0, remaining))) {
    if (file.size > 10 * 1024 * 1024) { toast(`${file.name} is over the 10 MB file limit.`); continue; }
    const alreadyAttachedBytes = attachedFiles.reduce((total, item) => total + item.size, 0);
    if (alreadyAttachedBytes + file.size > 16 * 1024 * 1024) { toast('Attachments can total up to 16 MB per message.'); continue; }
    const data = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    }).catch(() => null);
    if (data) attachedFiles.push({ name: file.name, data, size: file.size });
  }
  fileInput.value = '';
  renderFiles();
});

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

function formatAnswer(value) {
  const escaped = escapeHtml(value);
  const blocks = escaped.split(/\n{2,}/).map(block => {
    let text = block.trim();
    if (!text) return '';
    if (/^[-*] /.test(text)) return `<ul>${text.split('\n').map(line => `<li>${line.replace(/^[-*] /, '')}</li>`).join('')}</ul>`;
    text = text.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`(.+?)`/g, '<code>$1</code>');
    return `<p>${text.replace(/\n/g, '<br>')}</p>`;
  });
  return blocks.join('');
}

function appendMessage(role, text, citations = []) {
  const wrapper = document.createElement('article');
  wrapper.className = `message ${role}`;
  if (role === 'assistant') {
    const avatar = document.createElement('span');
    avatar.className = 'message-avatar';
    avatar.textContent = 't';
    wrapper.append(avatar);
  }
  const body = document.createElement('div');
  body.className = 'message-body';
  body.innerHTML = formatAnswer(text);
  if (citations.length) {
    const sources = document.createElement('div');
    sources.className = 'citation-list';
    citations.forEach((citation, index) => {
      try {
        const url = new URL(citation.url);
        if (!['http:', 'https:'].includes(url.protocol)) return;
        const link = document.createElement('a');
        link.href = url.href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = `${index + 1}. ${citation.title || url.hostname}`;
        sources.append(link);
      } catch { /* Ignore malformed citation URLs. */ }
    });
    if (sources.childElementCount) body.append(sources);
  }
  wrapper.append(body);
  conversation.append(wrapper);
  conversation.scrollTop = conversation.scrollHeight;
  return wrapper;
}

async function refreshChatList() {
  try {
    const response = await fetch('/api/chats');
    const chats = await response.json();
    if (!response.ok) throw new Error(chats.error || 'Could not load saved chats.');
    const list = $('#chatList');
    list.replaceChildren();
    chats.forEach(chat => {
      const row = document.createElement('div');
      row.className = `saved-chat${chat.id === currentChatId ? ' selected' : ''}`;
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'saved-chat-open';
      open.textContent = chat.title || 'Saved chat';
      open.title = chat.title || 'Saved chat';
      open.addEventListener('click', () => loadSavedChat(chat.id));
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'saved-chat-delete';
      remove.textContent = '×';
      remove.title = 'Delete saved chat';
      remove.setAttribute('aria-label', `Delete ${chat.title || 'saved chat'}`);
      remove.addEventListener('click', async () => {
        if (!confirm(`Delete “${chat.title || 'Saved chat'}”? This removes its saved transcript.`)) return;
        await chatSaveQueue.catch(() => {});
        const result = await fetch(`/api/chats/${encodeURIComponent(chat.id)}`, { method: 'DELETE' });
        if (!result.ok) { toast('Could not delete that chat.'); return; }
        if (currentChatId === chat.id) resetChat();
        refreshChatList();
      });
      row.append(open, remove);
      list.append(row);
    });
    if (!chats.length) {
      const empty = document.createElement('p');
      empty.className = 'folder-empty';
      empty.textContent = 'Saved conversations will appear here';
      list.append(empty);
    }
  } catch { /* Keep the chat usable if local history cannot be read. */ }
}

async function saveCurrentChat() {
  if (!messages.length) return;
  if (!currentChatId) currentChatId = crypto.randomUUID();
  if (!currentChatCreatedAt) currentChatCreatedAt = new Date().toISOString();
  const firstPrompt = messages.find(message => message.role === 'user')?.content || 'New chat';
  const payload = {
    id: currentChatId,
    title: firstPrompt.replace(/\s+/g, ' ').trim().slice(0, 90),
    createdAt: currentChatCreatedAt,
    messages: messages.map(message => ({
      role: message.role,
      content: message.content,
      ...(message.files?.length ? { files: message.files.map(file => ({ name: file.name })) } : {}),
      ...(message.citations?.length ? { citations: message.citations } : {})
    }))
  };
  chatSaveQueue = chatSaveQueue.catch(() => {}).then(async () => {
    const response = await fetch('/api/chats', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    if (!response.ok) throw new Error('Could not save this chat on the laptop.');
    refreshChatList();
  }).catch(() => toast('Tony could not save chat history. Check that the local server is running.'));
  return chatSaveQueue;
}

async function loadSavedChat(id) {
  try {
    const response = await fetch(`/api/chats/${encodeURIComponent(id)}`);
    const chat = await response.json();
    if (!response.ok) throw new Error(chat.error || 'Could not open saved chat.');
    currentChatId = chat.id;
    currentChatCreatedAt = chat.createdAt;
    messages.splice(0, messages.length, ...(chat.messages || []));
    welcome.classList.add('hidden');
    conversation.classList.remove('hidden');
    conversation.replaceChildren();
    messages.forEach(message => {
      let content = message.content || '';
      if (message.role === 'user' && message.files?.length) content += `\n\nAttachments: ${message.files.map(file => file.name).join(', ')}`;
      appendMessage(message.role, content, message.citations || []);
    });
    attachedFiles = [];
    renderFiles();
    promptBox.value = '';
    resizePrompt();
    refreshChatList();
  } catch (error) { toast(error.message); }
}

function resizePrompt() {
  promptBox.style.height = 'auto';
  promptBox.style.height = `${Math.min(promptBox.scrollHeight, 130)}px`;
}
promptBox.addEventListener('input', resizePrompt);
promptBox.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); form.requestSubmit(); }
});
document.addEventListener('keydown', event => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); resetChat(); }
});

document.querySelectorAll('.prompt-card').forEach(card => card.addEventListener('click', () => {
  promptBox.value = card.dataset.prompt;
  resizePrompt();
  promptBox.focus();
}));

function resetChat() {
  messages.length = 0;
  currentChatId = null;
  currentChatCreatedAt = null;
  conversation.replaceChildren();
  conversation.classList.add('hidden');
  welcome.classList.remove('hidden');
  attachedFiles = [];
  renderFiles();
  promptBox.value = '';
  resizePrompt();
  promptBox.focus();
  refreshChatList();
}
$('#newChat').addEventListener('click', resetChat);

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (busy) return;
  const text = promptBox.value.trim();
  if (!text && !attachedFiles.length) return;
  const webAction = !attachedFiles.length ? requestedWebAction(text) : null;
  const requestedSite = !attachedFiles.length ? requestedSiteName(text) : '';
  if (webAction || requestedSite) {
    welcome.classList.add('hidden');
    conversation.classList.remove('hidden');
    appendMessage('user', text);
    promptBox.value = '';
    resizePrompt();
    const site = webAction || findRequestedSite(text);
    let responseText;
    let citations = [];
    if (site) {
      responseText = webAction ? webAction.message : `Opening ${site.name}.`;
      citations = [{ title: `Open ${site.name}`, url: site.url }];
      const opened = window.open(site.url, '_blank');
      if (opened) opened.opener = null;
      else responseText += ' Your browser blocked the new tab; use the link below.';
    } else {
      responseText = `I can open sites you have added in Choose apps. Add “${requestedSite}” there first, then ask me to open it.`;
    }
    appendMessage('assistant', responseText, citations);
    messages.push({ role: 'user', content: text }, { role: 'assistant', content: responseText });
    saveCurrentChat();
    if (voiceReplyRequested) { voiceReplyRequested = false; speakTony(responseText); }
    return;
  }
  const provider = sessionStorage.getItem('tony-provider') || 'groq';
  const apiKey = sessionStorage.getItem(`tony-${provider}-key`) || '';

  welcome.classList.add('hidden');
  conversation.classList.remove('hidden');
  const files = attachedFiles;
  attachedFiles = [];
  renderFiles();
  appendMessage('user', `${text || 'Please analyze the attached file(s).'}${files.length ? `\n\n📎 ${files.map(file => file.name).join(', ')}` : ''}`);
  messages.push({ role: 'user', content: text || 'Please analyze the attached file(s).', files });
  saveCurrentChat();
  promptBox.value = '';
  resizePrompt();
  busy = true;
  $('#sendButton').disabled = true;
  const loading = appendMessage('assistant', 'Looking into this…');
  loading.querySelector('.message-body').classList.add('typing');
  try {
    const recentMessages = messages.slice(-20);
    const response = await fetch('/api/chat', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider, apiKey, messages: recentMessages.map((message, index) => ({
        ...message,
        ...(Array.isArray(message.files) ? { files: index === recentMessages.length - 1 ? message.files.filter(file => typeof file.data === 'string') : [] } : {})
      })) })
    });
    const result = await response.json();
    loading.remove();
    if (!response.ok) throw new Error(result.error || 'The request failed.');
    messages.push({ role: 'assistant', content: result.text, citations: result.citations || [] });
    saveCurrentChat();
    appendMessage('assistant', result.text, result.citations || []);
    if (voiceReplyRequested) {
      voiceReplyRequested = false;
      speakTony(result.text);
    }
  } catch (error) {
    loading.remove();
    appendMessage('assistant', `I couldn’t complete that request: ${error.message}`);
    if (voiceReplyRequested) {
      voiceReplyRequested = false;
      setVoiceStatus('I could not complete that. Check the chat for details.', 'error');
    }
    if (/API key/i.test(error.message)) openSettings();
  } finally {
    busy = false;
    $('#sendButton').disabled = false;
    promptBox.focus();
  }
});

document.addEventListener('dragover', event => event.preventDefault());
document.addEventListener('drop', event => {
  event.preventDefault();
  const files = Array.from(event.dataTransfer.files);
  if (!files.length) return;
  const transfer = new DataTransfer();
  files.forEach(file => transfer.items.add(file));
  fileInput.files = transfer.files;
  fileInput.dispatchEvent(new Event('change'));
  promptBox.focus();
});

const voiceDialog = $('#voiceDialog');
const voiceReactor = $('#voiceReactor');
const voiceStatus = $('#voiceStatus');
const voiceTranscript = $('#voiceTranscript');
let voiceConversationActive = false;
let voiceRestartTimer = null;
let voiceSilenceTimer = null;
let voiceTurnTimer = null;
let activeVoiceTurn = null;
let voiceTurnSequence = 0;

function setVoiceStatus(text, state = 'idle') {
  voiceStatus.textContent = text;
  voiceReactor.dataset.state = state;
  $('#voiceStart').textContent = voiceConversationActive ? 'Stop listening' : 'Start listening';
}

function stopWakeCapture() {
  clearInterval(wakeMonitorTimer);
  wakeMonitorTimer = null;
  clearTimeout(wakeRestartTimer);
  wakeRestartTimer = null;
  const recognition = wakeRecognition;
  wakeRecognition = null;
  if (recognition) {
    recognition.onend = null;
    try { recognition.abort(); } catch { /* It may already be stopped. */ }
  }
  if (wakeStream) wakeStream.getTracks().forEach(track => track.stop());
  wakeStream = null;
  if (wakeAudioContext) wakeAudioContext.close().catch(() => {});
  wakeAudioContext = null;
  wakeAnalyser = null;
}

function wakePhraseMatches(text) {
  const normalized = text.toLowerCase().replace(/[\u2018\u2019']/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  return /\bdaddy(?:s| is) home\b/.test(normalized);
}

function beginWakePhraseCheck(SpeechRecognition) {
  stopWakeCapture();
  if (!wakeEnabled || voiceConversationActive) return;
  const recognition = new SpeechRecognition();
  wakeRecognition = recognition;
  recognition.lang = 'en-US';
  recognition.continuous = false;
  recognition.interimResults = true;
  $('#wakeStatus').textContent = 'Clap detected. Say “Daddy’s home” now.';
  recognition.onresult = event => {
    if (wakeRecognition !== recognition || !wakeEnabled) return;
    const heard = Array.from(event.results, result => result[0]?.transcript || '').join(' ');
    if (wakePhraseMatches(heard)) activateWakePhrase();
  };
  recognition.onerror = event => {
    if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
      wakeEnabled = false;
      localStorage.setItem('tony-wake-enabled', 'false');
      $('#wakeToggle').checked = false;
      $('#wakeStatus').textContent = 'Speech recognition was denied. Allow it, then turn wake mode on again.';
      stopWakeCapture();
    } else if (event.error !== 'no-speech' && event.error !== 'aborted') {
      $('#wakeStatus').textContent = `Could not recognize the wake phrase (${event.error}); returning to clap mode.`;
    }
  };
  recognition.onend = () => {
    if (wakeRecognition === recognition) wakeRecognition = null;
    if (wakeEnabled && !voiceConversationActive) wakeRestartTimer = setTimeout(startWakeMode, 700);
  };
  try { recognition.start(); }
  catch { stopWakeCapture(); wakeRestartTimer = setTimeout(startWakeMode, 1000); }
}

async function startWakeMode() {
  if (!wakeEnabled || voiceConversationActive || wakeRecognition || wakeStream) return;
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!navigator.mediaDevices?.getUserMedia || !SpeechRecognition) {
    $('#wakeStatus').textContent = 'Wake phrase needs microphone access and current Chrome or Edge speech recognition.';
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    if (!wakeEnabled || voiceConversationActive) { stream.getTracks().forEach(track => track.stop()); return; }
    wakeStream = stream;
    wakeAudioContext = new AudioContext();
    await wakeAudioContext.resume();
    wakeAnalyser = wakeAudioContext.createAnalyser();
    wakeAnalyser.fftSize = 2048;
    wakeAudioContext.createMediaStreamSource(stream).connect(wakeAnalyser);
    const samples = new Float32Array(wakeAnalyser.fftSize);
    $('#wakeStatus').textContent = 'Listening for one clap, then “Daddy’s home.” Keep this page open.';
    wakeMonitorTimer = setInterval(() => {
      if (!wakeAnalyser) return;
      wakeAnalyser.getFloatTimeDomainData(samples);
      let power = 0, peak = 0;
      for (const sample of samples) { const value = Math.abs(sample); power += sample * sample; if (value > peak) peak = value; }
      const rms = Math.sqrt(power / samples.length);
      if (peak > 0.65 && rms > 0.035 && peak > rms * 5 && Date.now() - lastClapAt > 850) {
        lastClapAt = Date.now();
        beginWakePhraseCheck(SpeechRecognition);
      }
    }, 45);
  } catch (error) {
    stopWakeCapture();
    $('#wakeStatus').textContent = `Could not enable wake mode: ${error.name === 'NotAllowedError' ? 'allow microphone access in your browser settings.' : error.message}`;
  }
}

function activateWakePhrase() {
  if (!wakeEnabled || voiceConversationActive) return;
  voiceConversationActive = true;
  stopWakeCapture();
  if (!voiceDialog.open) voiceDialog.showModal();
  voiceTranscript.textContent = 'Wake phrase recognized. Go ahead; Tony is listening.';
  setVoiceStatus('I’m listening...', 'listening');
  setTimeout(startVoiceListening, 450);
}

$('#wakeToggle').checked = wakeEnabled;
$('#wakeToggle').addEventListener('change', () => {
  wakeEnabled = $('#wakeToggle').checked;
  localStorage.setItem('tony-wake-enabled', String(wakeEnabled));
  if (wakeEnabled) startWakeMode();
  else {
    stopWakeCapture();
    $('#wakeStatus').textContent = 'Off. Tony does not listen while this is off.';
  }
});
if (wakeEnabled) setTimeout(startWakeMode, 600);

function armVoiceSilenceTimer() {
  if (voiceSilenceTimer) return;
  voiceSilenceTimer = setTimeout(() => {
    voiceSilenceTimer = null;
    if (!voiceConversationActive) return;
    voiceConversationActive = false;
    clearTimeout(voiceRestartTimer);
    clearTimeout(voiceTurnTimer);
    activeRecognition?.abort();
    activeRecognition = null;
    activeVoiceTurn = null;
    const message = "I didn't hear anything for 10 seconds. I'll wait for the wake phrase again.";
    voiceTranscript.textContent = 'No speech heard for 10 seconds.';
    setVoiceStatus('No speech detected. Ready when you are.');
    speakTony(message);
  }, 10000);
}

function refreshVoiceChoices() {
  const select = $('#voiceSelect');
  if (!select || !('speechSynthesis' in window)) return;
  const previousVoice = localStorage.getItem('tony-voice');
  const voiceChoiceIsExplicit = localStorage.getItem('tony-voice-explicit') === 'true';
  const savedVoice = voiceChoiceIsExplicit && previousVoice
    ? previousVoice
    : (!previousVoice || previousVoice === 'fish' || previousVoice === 'browser' ? 'local' : previousVoice);
  const voices = window.speechSynthesis.getVoices();
  select.replaceChildren();
  const browserOption = document.createElement('option');
  browserOption.value = 'browser';
  browserOption.textContent = 'Browser default voice';
  select.append(browserOption);
  const localOption = document.createElement('option');
  localOption.value = 'local';
  localOption.textContent = 'Local sample voice (checking availability...)';
  localOption.disabled = true;
  select.append(localOption);
  if (!voices.length) {
    select.value = savedVoice === 'local' ? 'local' : 'browser';
    return;
  }
  voices.forEach(voice => {
    const option = document.createElement('option');
    option.value = voice.voiceURI;
    option.textContent = `${voice.name} (${voice.lang})`;
    select.append(option);
  });
  if (savedVoice === 'local' || savedVoice === 'browser' || voices.some(voice => voice.voiceURI === savedVoice)) select.value = savedVoice;
  else {
    const preferred = voices.find(voice => voice.lang.toLowerCase().startsWith((navigator.language || 'en').toLowerCase().slice(0, 2)));
    if (preferred) select.value = preferred.voiceURI;
  }
}

async function updateLocalVoiceStatus() {
  const option = $('#voiceSelect').querySelector('option[value="local"]');
  if (!option) return;
  try {
    const response = await fetch('/api/voice/status');
    const status = await response.json();
    option.disabled = !status.ready;
    option.textContent = status.ready
      ? 'Uploaded voice sample (local XTTS-v2)'
      : status.error && /application control|code integrity|signing level/i.test(status.error)
        ? 'Local voice blocked by Windows policy'
        : status.enabled ? 'Local voice unavailable' : 'Local sample voice unavailable';
    const statusLine = $('#voiceSampleStatus');
    if (status.ready) {
      if (localStorage.getItem('tony-voice-explicit') !== 'true') {
        $('#voiceSelect').value = 'local';
        localStorage.setItem('tony-voice', 'local');
      }
      statusLine.textContent = $('#voiceSelect').value === 'local'
        ? 'Using your uploaded voice sample with local XTTS-v2.'
        : 'Uploaded voice sample is ready. Choose it here to use it.';
    } else if (/application control|code integrity|signing level/i.test(status.error || '')) {
      statusLine.textContent = 'Windows Application Control blocked the local voice engine. An administrator must allow its Python extension; Tony will not silently switch voices.';
    } else if (!status.enabled) {
      statusLine.textContent = 'Local XTTS is disabled. Set TONY_LOCAL_XTTS=true in .env and restart Tony to use the uploaded sample.';
    } else {
      statusLine.textContent = 'The local voice engine did not start. Check the Tony terminal for its startup error.';
    }
  } catch {
    option.disabled = true;
    option.textContent = 'Local sample voice unavailable';
    $('#voiceSampleStatus').textContent = 'Could not check the uploaded voice engine. Restart Tony and reopen Voice to check again.';
  }
}

if ('speechSynthesis' in window) window.speechSynthesis.addEventListener?.('voiceschanged', () => {
  refreshVoiceChoices();
  updateLocalVoiceStatus();
});
$('#voiceSelect').addEventListener('change', () => {
  localStorage.setItem('tony-voice', $('#voiceSelect').value);
  localStorage.setItem('tony-voice-explicit', 'true');
  updateLocalVoiceStatus();
});

function finishTonySpeech() {
  if (voiceConversationActive) {
    setVoiceStatus('Your turn...', 'listening');
    voiceRestartTimer = setTimeout(startVoiceListening, 450);
  } else {
    setVoiceStatus(wakeEnabled ? 'Wake phrase is active.' : 'Reply is ready in the chat.');
    if (wakeEnabled) wakeRestartTimer = setTimeout(startWakeMode, 800);
  }
}

async function speakTony(text) {
  if ($('#voiceSelect').value === 'local') {
    setVoiceStatus('Tony is preparing his voice...', 'thinking');
    try {
      const response = await fetch('/api/tts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: text.slice(0, 5000) })
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || 'The local voice could not generate speech.');
      }
      const audioUrl = URL.createObjectURL(await response.blob());
      const player = new Audio(audioUrl);
      player.onplay = () => setVoiceStatus('Tony is speaking...', 'speaking');
      player.onended = () => { URL.revokeObjectURL(audioUrl); finishTonySpeech(); };
      player.onerror = () => { URL.revokeObjectURL(audioUrl); setVoiceStatus('Could not play generated audio.', 'error'); };
      await player.play();
    } catch (error) {
      setVoiceStatus(`Uploaded voice unavailable: ${error.message}`, 'error');
      toast(`Tony could not use the uploaded voice: ${error.message}`);
      if (voiceConversationActive) voiceRestartTimer = setTimeout(startVoiceListening, 900);
    }
    return;
  }
  if (!voiceDialog.open || !('speechSynthesis' in window) || !('SpeechSynthesisUtterance' in window)) {
    setVoiceStatus('Reply is ready in the chat.');
    if (voiceConversationActive) voiceRestartTimer = setTimeout(startVoiceListening, 500);
    return;
  }
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  const selectedVoice = window.speechSynthesis.getVoices().find(voice => voice.voiceURI === $('#voiceSelect').value);
  if (selectedVoice) utterance.voice = selectedVoice;
  utterance.onstart = () => setVoiceStatus('Tony is speaking...', 'speaking');
  utterance.onend = finishTonySpeech;
  utterance.onerror = () => setVoiceStatus('Reply is ready in the chat.');
  window.speechSynthesis.speak(utterance);
}

function stopVoiceConversation(message = 'Conversation ended.') {
  voiceConversationActive = false;
  clearTimeout(voiceRestartTimer);
  clearTimeout(voiceSilenceTimer);
  clearTimeout(voiceTurnTimer);
  voiceSilenceTimer = null;
  voiceTurnTimer = null;
  activeVoiceTurn = null;
  activeRecognition?.abort();
  activeRecognition = null;
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  setVoiceStatus(message);
  if (wakeEnabled) {
    $('#wakeStatus').textContent = 'Waiting for a clap, then “Daddy’s home.”';
    wakeRestartTimer = setTimeout(startWakeMode, 700);
  }
}

function submitVoiceTurn(turn, transcript) {
  if (!voiceConversationActive || turn.submitted || activeVoiceTurn !== turn) return;
  turn.submitted = true;
  activeVoiceTurn = null;
  clearTimeout(voiceTurnTimer);
  voiceTurnTimer = null;
  clearTimeout(voiceSilenceTimer);
  voiceSilenceTimer = null;
  const cleanTranscript = transcript.trim();
  if (/^(stop|end|exit|goodbye|stop listening)$/i.test(cleanTranscript)) {
    stopVoiceConversation('Conversation ended.');
    return;
  }
  voiceTranscript.textContent = `You: ${cleanTranscript}`;
  setVoiceStatus('Tony is thinking...', 'thinking');
  promptBox.value = cleanTranscript;
  voiceReplyRequested = true;
  form.requestSubmit();
}

function startVoiceListening() {
  if (!voiceConversationActive || busy) return;
  stopWakeCapture();
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    stopVoiceConversation('Voice input is unavailable here. Try current Chrome or Edge.');
    return;
  }
  try {
    activeRecognition?.abort();
    const recognition = new SpeechRecognition();
    const turn = { id: ++voiceTurnSequence, finalParts: [], interimParts: [], heardSpeech: false, submitted: false };
    activeRecognition = recognition;
    activeVoiceTurn = turn;
    recognition.lang = navigator.language || 'en-US';
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.onstart = () => {
      voiceTranscript.textContent = 'Listening now. Start speaking whenever you are ready.';
      setVoiceStatus('Listening...', 'listening');
      armVoiceSilenceTimer();
    };
    recognition.onspeechstart = () => {
      clearTimeout(voiceSilenceTimer);
      voiceSilenceTimer = null;
      setVoiceStatus('I hear you...', 'listening');
    };
    recognition.onresult = event => {
      if (activeVoiceTurn !== turn || turn.submitted) return;
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        const words = result[0].transcript.trim();
        if (result.isFinal) {
          turn.finalParts[index] = words;
          turn.interimParts[index] = '';
        }
        else turn.interimParts[index] = words;
      }
      const finalText = turn.finalParts.filter(Boolean).join(' ').trim();
      const interimText = turn.interimParts.filter(Boolean).join(' ').trim();
      const preview = [finalText, interimText].filter(Boolean).join(' ').trim();
      if (!preview) return;
      turn.heardSpeech = true;
      clearTimeout(voiceSilenceTimer);
      voiceSilenceTimer = null;
      voiceTranscript.textContent = `You: ${preview}`;
      setVoiceStatus('Keep speaking. Pause when you are finished.', 'listening');
      clearTimeout(voiceTurnTimer);
      const pauseMs = finalText && !interimText && /[.!?]$/.test(finalText) ? 1100 : 2000;
      voiceTurnTimer = setTimeout(() => {
        if (activeVoiceTurn !== turn || turn.submitted) return;
        setVoiceStatus('Finishing your question...', 'thinking');
        try { recognition.stop(); }
        catch { submitVoiceTurn(turn, [turn.finalParts.filter(Boolean).join(' '), turn.interimParts.filter(Boolean).join(' ')].filter(Boolean).join(' ')); }
      }, pauseMs);
    };
    recognition.onerror = event => {
      if (activeVoiceTurn !== turn) return;
      if (event.error === 'no-speech') {
        setVoiceStatus('Still listening...', 'listening');
        return;
      }
      const message = event.error === 'not-allowed' ? 'Allow microphone access, then start the conversation again.' : 'I could not hear that. Start the conversation to retry.';
      stopVoiceConversation(message);
    };
    recognition.onend = () => {
      if (activeRecognition === recognition) activeRecognition = null;
      if (activeVoiceTurn !== turn) return;
      const finalText = turn.finalParts.filter(Boolean).join(' ').trim();
      const interimText = turn.interimParts.filter(Boolean).join(' ').trim();
      const transcript = [finalText, interimText].filter(Boolean).join(' ').trim();
      if (transcript) {
        submitVoiceTurn(turn, transcript);
      } else if (voiceConversationActive) {
        activeVoiceTurn = null;
        setVoiceStatus(turn.heardSpeech ? 'I could not make that out. Try again.' : 'Listening...', turn.heardSpeech ? 'error' : 'listening');
        if (turn.heardSpeech) voiceTranscript.textContent = 'I could not make that out. Please try again.';
        armVoiceSilenceTimer();
        voiceRestartTimer = setTimeout(startVoiceListening, 350);
      }
    };
    recognition.start();
  } catch {
    stopVoiceConversation('Could not start voice input. Check microphone permission.');
  }
}

$('#voiceOpen').addEventListener('click', () => {
  refreshVoiceChoices();
  updateLocalVoiceStatus();
  voiceTranscript.textContent = wakeEnabled ? 'Hands-free wake is enabled. Clap once and say “Daddy’s home,” or start manually.' : 'Start a conversation, or enable the hands-free wake phrase below.';
  setVoiceStatus(wakeEnabled ? 'Wake phrase is active.' : 'Ready when you are.');
  voiceDialog.showModal();
});
$('#voiceStart').addEventListener('click', () => {
  if (voiceConversationActive) stopVoiceConversation();
  else {
    voiceConversationActive = true;
    voiceTranscript.textContent = 'Listening now. Start speaking whenever you are ready.';
    setVoiceStatus('Listening...', 'listening');
    startVoiceListening();
  }
});
$('#voiceClose').addEventListener('click', () => voiceDialog.close());
voiceDialog.addEventListener('close', () => {
  stopVoiceConversation('Conversation ended.');
  voiceReplyRequested = false;
});

refreshChatList();
refreshProjects();
