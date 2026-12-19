/**
 * The chat page. No framework and no build step: it sends a message, reads the
 * event stream, and draws what the agent is doing as it happens.
 */
import { citedNumbers, renderMarkdown } from '/markdown.js';

const thread = document.getElementById('thread');
const empty = document.getElementById('empty');
const form = document.getElementById('composer');
const input = document.getElementById('input');
const sendButton = document.getElementById('send');

// "Monday" means the user's Monday, so the server needs their timezone.
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;

// A chat is a session. The id lives in the browser so a reload keeps the chat.
// Memory is not tied to it: every chat can recall every earlier chat.
let sessionId = localStorage.getItem('recall.session') ?? newSessionId();
function newSessionId() {
  // randomUUID needs https or localhost; fall back so a LAN address still works.
  const id = crypto.randomUUID?.() ?? `s-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  localStorage.setItem('recall.session', id);
  return id;
}

/** Every source seen in this chat, by citation number. */
const sources = new Map();
let running = null; // AbortController of the turn in progress

// ---------- drawing ----------

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const nearBottom = () => thread.scrollHeight - thread.scrollTop - thread.clientHeight < 80;
const scrollDown = () => (thread.scrollTop = thread.scrollHeight);

function formatWhen(ms) {
  return new Date(ms).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function addUserMessage(text, askedAt) {
  empty.hidden = true;
  const wrap = el('div', 'user');
  wrap.append(el('div', 'bubble', text), el('time', '', formatWhen(askedAt)));
  thread.append(wrap);
}

/** An agent message with its parts. Returns handles to update it while streaming. */
function addAgentMessage() {
  const wrap = el('div', 'agent');
  const activity = el('div', 'activity');
  const answer = el('div', 'answer');
  const sourceList = el('ul', 'sources');
  const meta = el('div', 'meta');
  wrap.append(activity, answer, sourceList, meta);
  thread.append(wrap);
  return { activity, answer, sourceList, meta };
}

function drawAnswer(view, text, streaming) {
  view.answer.innerHTML = renderMarkdown(text, sources);
  view.answer.classList.toggle('caret', streaming);
}

/** List the sources the answer actually cites. */
function drawSources(view, text) {
  view.sourceList.replaceChildren();
  for (const n of citedNumbers(text)) {
    const source = sources.get(n);
    if (!source) continue;
    const item = el('li');
    const link = el('a', '', source.title);
    link.href = source.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    item.append(el('span', 'n', `[${n}]`), link, el('span', 'host', new URL(source.url).hostname.replace(/^www\./, '')));
    view.sourceList.append(item);
  }
}

function drawMetrics(view, m) {
  const parts = [`${(m.totalMs / 1000).toFixed(1)}s`];
  if (m.firstTokenMs !== null) parts.push(`first words at ${(m.firstTokenMs / 1000).toFixed(1)}s`);
  if (m.searches > 0) parts.push(`${m.searches} search${m.searches === 1 ? '' : 'es'} in ${(m.searchMs / 1000).toFixed(1)}s`);
  parts.push(`memory lookup ${m.recallMs}ms`);
  view.meta.textContent = parts.join(' · ');
}

// ---------- one turn ----------

/** Read a Server-Sent Events response and call `onEvent` for each event. */
async function readEvents(response, onEvent) {
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let end;
    while ((end = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const data = frame.split('\n').find((l) => l.startsWith('data: '));
      if (data) onEvent(JSON.parse(data.slice(6)));
    }
  }
}

async function send(message) {
  if (running || !message.trim()) return;
  addUserMessage(message, Date.now());
  const view = addAgentMessage();
  const thinking = el('span', 'chip busy', 'Thinking');
  view.activity.append(thinking);
  scrollDown();

  running = new AbortController();
  sendButton.textContent = 'Stop';
  sendButton.classList.add('stop');

  let text = '';
  let frame = 0;
  // Redraw at most once per animation frame, however fast tokens arrive.
  const scheduleDraw = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const stick = nearBottom();
      drawAnswer(view, text, true);
      if (stick) scrollDown();
    });
  };

  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, sessionId, tz }),
      signal: running.signal,
    });
    if (!response.ok) throw new Error((await response.json()).error ?? `HTTP ${response.status}`);

    await readEvents(response, (event) => {
      switch (event.type) {
        case 'recall':
          view.activity.insertBefore(el('span', 'chip memory', event.summary), thinking);
          break;
        case 'search':
          thinking.remove();
          for (const q of event.queries) {
            const chip = el('span', 'chip busy search', `Searching: ${q.query}${q.since ? ` (since ${q.since})` : ''}`);
            chip.title = q.query;
            view.activity.append(chip);
          }
          break;
        case 'sources':
          for (const s of event.sources) sources.set(s.n, s);
          view.activity.querySelectorAll('.search.busy').forEach((c) => {
            c.classList.remove('busy');
            c.textContent = c.textContent.replace('Searching:', 'Searched:');
          });
          break;
        case 'delta':
          thinking.remove();
          text += event.text;
          scheduleDraw();
          break;
        case 'done':
          for (const s of event.sources) sources.set(s.n, s);
          drawMetrics(view, event.metrics);
          break;
        case 'error':
          view.meta.textContent = event.message;
          view.meta.classList.add('error');
          break;
      }
      if (nearBottom()) scrollDown();
    });
  } catch (err) {
    if (err.name !== 'AbortError') {
      view.meta.textContent = `Could not reach the agent: ${err.message}`;
      view.meta.classList.add('error');
    } else {
      view.meta.textContent = 'Stopped. This exchange was not saved to memory.';
    }
  } finally {
    cancelAnimationFrame(frame);
    thinking.remove();
    view.activity.querySelectorAll('.busy').forEach((c) => c.classList.remove('busy'));
    drawAnswer(view, text, false);
    drawSources(view, text);
    running = null;
    sendButton.textContent = 'Send';
    sendButton.classList.remove('stop');
    input.focus();
  }
}

// ---------- wiring ----------

form.addEventListener('submit', (e) => {
  e.preventDefault();
  if (running) return running.abort(); // the button is "Stop" while a turn runs
  const message = input.value;
  input.value = '';
  input.style.height = 'auto';
  send(message);
});

input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    form.requestSubmit();
  }
});

input.addEventListener('input', () => {
  input.style.height = 'auto';
  input.style.height = `${input.scrollHeight}px`;
});

document.getElementById('examples').addEventListener('click', (e) => {
  if (e.target instanceof HTMLButtonElement) send(e.target.textContent);
});

document.getElementById('new-chat').addEventListener('click', () => {
  if (running) running.abort();
  sessionId = newSessionId();
  sources.clear();
  thread.querySelectorAll('.user, .agent').forEach((n) => n.remove());
  empty.hidden = false;
  input.focus();
});

// Restore this chat after a reload.
try {
  const res = await fetch(`/api/session?sessionId=${encodeURIComponent(sessionId)}`);
  const { model, turns } = await res.json();
  document.getElementById('model').textContent = model;
  for (const t of turns) for (const s of t.sources) sources.set(s.n, s);
  for (const t of turns) {
    addUserMessage(t.question, t.askedAt);
    const view = addAgentMessage();
    drawAnswer(view, t.answer, false);
    drawSources(view, t.answer);
  }
  scrollDown();
} catch {
  // The page still works without history.
}
