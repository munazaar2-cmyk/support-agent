// SaaS Support Agent embeddable widget.
// Bundled to a single IIFE (dist/widget.js). All customer-visible text is
// rendered via textContent inside a Shadow DOM root — never innerHTML.

declare global {
  interface Window {
    SupportAgent?: { identityToken?: string };
  }
}

interface WidgetScriptElement extends HTMLScriptElement {
  dataset: DOMStringMap & { key?: string; api?: string };
}

interface SessionResponse {
  sessionToken: string;
  expiresAt: number;
  verified: boolean;
}

interface PollResponse {
  messages: Array<{ id: string; body: string; createdAt: string }>;
  state: 'idle' | 'thinking' | 'handed_off';
}

export interface WidgetOptions {
  apiBase?: string;
  publicKey?: string;
  doc?: Document;
  storage?: Storage | null;
  fetchImpl?: typeof fetch;
  now?: () => number;
  schedule?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  unschedule?: (handle: ReturnType<typeof setTimeout>) => void;
}

const FAST_POLL_MS = 4_000;
const SLOW_POLL_MS = 15_000;
const IDLE_AFTER_MS = 2 * 60 * 1000;
const CLOSED_STOP_MS = 10 * 60 * 1000;
const SESSION_STORAGE_PREFIX = 'sa_widget_session_';

function findScript(doc: Document): WidgetScriptElement | null {
  const current = doc.currentScript as WidgetScriptElement | null;
  if (current && typeof current.dataset?.key === 'string') {
    return current;
  }
  const candidates = doc.querySelectorAll<WidgetScriptElement>('script[data-key]');
  for (const candidate of candidates) {
    if (candidate.dataset.key) {
      return candidate;
    }
  }
  return null;
}

function randomSessionId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function loadSessionId(storage: Storage | null, publicKey: string): string {
  const key = `${SESSION_STORAGE_PREFIX}${publicKey}`;
  try {
    const existing = storage?.getItem(key);
    if (existing && /^[A-Za-z0-9_-]{8,128}$/.test(existing)) {
      return existing;
    }
    const created = randomSessionId();
    storage?.setItem(key, created);
    return created;
  } catch {
    return randomSessionId();
  }
}

export function initSupportWidget(options: WidgetOptions = {}): void {
  const doc = options.doc ?? document;
  const script = findScript(doc);
  const requestedKey = options.publicKey ?? script?.dataset.key;
  if (!requestedKey || !requestedKey.startsWith('wk_')) {
    return;
  }
  const publicKey: string = requestedKey;
  const apiBase = (options.apiBase ?? script?.dataset.api ??
    (script?.src ? new URL(script.src).origin : '')).replace(/\/+$/, '');
  if (!apiBase) {
    return;
  }
  const fetchImpl = options.fetchImpl ?? fetch.bind(globalThis);
  const now = options.now ?? (() => Date.now());
  const schedule = options.schedule ?? ((fn, ms) => setTimeout(fn, ms));
  const unschedule = options.unschedule ?? ((handle: ReturnType<typeof setTimeout>) => clearTimeout(handle));

  let storage: Storage | null = options.storage ?? null;
  if (storage === null) {
    try {
      storage = doc.defaultView?.localStorage ?? null;
    } catch {
      storage = null;
    }
  }
  const sessionId = loadSessionId(storage, publicKey);
  const identityToken = doc.defaultView?.SupportAgent?.identityToken;

  // --- Shadow DOM UI ---
  const host = doc.createElement('div');
  host.id = 'sa-widget-host';
  doc.body.appendChild(host);
  const shadow = host.attachShadow({ mode: 'open' });

  const style = doc.createElement('style');
  style.textContent = `
    :host { all: initial; }
    .sa-launcher { position: fixed; right: 20px; bottom: 20px; z-index: 2147483000;
      width: 56px; height: 56px; border-radius: 50%; border: 0; cursor: pointer;
      background: #2563eb; color: #fff; font-size: 24px; box-shadow: 0 4px 14px rgba(0,0,0,.25); }
    .sa-panel { position: fixed; right: 20px; bottom: 88px; z-index: 2147483000;
      width: 340px; max-width: calc(100vw - 40px); height: 440px; max-height: calc(100vh - 120px);
      display: flex; flex-direction: column; background: #fff; color: #111;
      border: 1px solid #e5e7eb; border-radius: 12px; box-shadow: 0 8px 30px rgba(0,0,0,.18);
      font-family: system-ui, -apple-system, sans-serif; font-size: 14px; }
    .sa-hidden { display: none !important; }
    .sa-header { padding: 12px 14px; border-bottom: 1px solid #e5e7eb; font-weight: 600; }
    .sa-log { flex: 1; overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 8px; }
    .sa-msg { max-width: 85%; padding: 8px 12px; border-radius: 12px; white-space: pre-wrap; word-break: break-word; }
    .sa-msg-customer { align-self: flex-end; background: #2563eb; color: #fff; }
    .sa-msg-agent { align-self: flex-start; background: #f3f4f6; color: #111; }
    .sa-status { align-self: center; color: #6b7280; font-size: 12px; padding: 4px; }
    .sa-error { align-self: center; color: #b91c1c; font-size: 12px; padding: 4px; text-align: center; }
    .sa-form { display: flex; gap: 8px; padding: 10px; border-top: 1px solid #e5e7eb; }
    .sa-input { flex: 1; border: 1px solid #d1d5db; border-radius: 8px; padding: 8px 10px; font-size: 14px; }
    .sa-send { border: 0; border-radius: 8px; background: #2563eb; color: #fff; padding: 8px 14px; cursor: pointer; }
    .sa-send:disabled { opacity: .5; cursor: default; }
  `;
  shadow.appendChild(style);

  const launcher = doc.createElement('button');
  launcher.className = 'sa-launcher';
  launcher.type = 'button';
  launcher.setAttribute('aria-label', 'Open support chat');
  launcher.textContent = '💬';

  const panel = doc.createElement('div');
  panel.className = 'sa-panel sa-hidden';
  const header = doc.createElement('div');
  header.className = 'sa-header';
  header.textContent = 'Support';
  const log = doc.createElement('div');
  log.className = 'sa-log';
  const statusLine = doc.createElement('div');
  statusLine.className = 'sa-status';
  const errorLine = doc.createElement('div');
  errorLine.className = 'sa-error';
  const form = doc.createElement('form');
  form.className = 'sa-form';
  const input = doc.createElement('input');
  input.className = 'sa-input';
  input.type = 'text';
  input.maxLength = 4000;
  input.placeholder = 'Type your message…';
  input.setAttribute('aria-label', 'Message');
  const sendButton = doc.createElement('button');
  sendButton.className = 'sa-send';
  sendButton.type = 'submit';
  sendButton.textContent = 'Send';
  form.appendChild(input);
  form.appendChild(sendButton);
  panel.appendChild(header);
  panel.appendChild(log);
  panel.appendChild(statusLine);
  panel.appendChild(errorLine);
  panel.appendChild(form);
  shadow.appendChild(launcher);
  shadow.appendChild(panel);

  // --- State ---
  let sessionToken: string | null = null;
  let sessionReady: Promise<void> | null = null;
  let lastMessageId: string | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let panelOpen = false;
  let closedAt: number | null = null;
  let lastActivityAt = now();
  let sending = false;

  function appendBubble(kind: 'customer' | 'agent' | 'status' | 'error', text: string): void {
    const el = doc.createElement('div');
    el.className = kind === 'customer' || kind === 'agent' ? `sa-msg sa-msg-${kind}` : `sa-${kind}`;
    el.textContent = text;
    log.appendChild(el);
    log.scrollTop = log.scrollHeight;
  }

  function setStatus(text: string): void {
    statusLine.textContent = text;
  }

  function setError(text: string): void {
    errorLine.textContent = text;
  }

  function touchActivity(): void {
    lastActivityAt = now();
    closedAt = null;
  }

  async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (sessionToken) {
      headers.set('Authorization', `Bearer ${sessionToken}`);
    }
    if (init.body !== undefined && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    return fetchImpl(`${apiBase}${path}${path.includes('?') ? '&' : '?'}key=${encodeURIComponent(publicKey)}`, {
      ...init,
      headers,
      credentials: 'omit',
    });
  }

  async function ensureSession(): Promise<boolean> {
    if (sessionToken) {
      return true;
    }
    if (!sessionReady) {
      sessionReady = (async () => {
        const body: Record<string, unknown> = { publicKey, sessionId };
        if (identityToken) {
          body.identityToken = identityToken;
        }
        const response = await apiFetch('/v1/widget/sessions', {
          method: 'POST',
          body: JSON.stringify(body),
        });
        if (!response.ok) {
          throw new Error(`session_${response.status}`);
        }
        const data = await response.json() as SessionResponse;
        sessionToken = data.sessionToken;
      })();
      sessionReady.catch(() => {
        sessionReady = null;
      });
    }
    try {
      await sessionReady;
      return true;
    } catch {
      setError('Chat is unavailable right now. Please try again shortly.');
      return false;
    }
  }

  function schedulePoll(delay: number): void {
    if (pollTimer !== null) {
      unschedule(pollTimer);
    }
    pollTimer = schedule(() => void poll(), delay);
  }

  async function poll(): Promise<void> {
    pollTimer = null;
    if (!panelOpen || closedAt !== null && now() - closedAt > CLOSED_STOP_MS) {
      return;
    }
    if (sessionToken === null) {
      schedulePoll(FAST_POLL_MS);
      return;
    }
    try {
      const query = lastMessageId ? `after=${encodeURIComponent(lastMessageId)}` : '';
      const response = await apiFetch(`/v1/widget/messages${query ? `?${query}` : ''}`);
      if (response.status === 401 || response.status === 403) {
        sessionToken = null;
        sessionReady = null;
        setError('Your session expired. Reopen the chat to continue.');
        schedulePoll(FAST_POLL_MS);
        return;
      }
      if (!response.ok) {
        throw new Error(`poll_${response.status}`);
      }
      setError('');
      const data = await response.json() as PollResponse;
      for (const message of data.messages) {
        appendBubble('agent', message.body);
        lastMessageId = message.id;
      }
      if (data.state === 'thinking') {
        setStatus('Thinking…');
      } else if (data.state === 'handed_off') {
        setStatus('A teammate will follow up.');
      } else {
        setStatus('');
      }
    } catch {
      setError('Connection problem — retrying.');
    }
    const idleFor = now() - lastActivityAt;
    schedulePoll(idleFor > IDLE_AFTER_MS ? SLOW_POLL_MS : FAST_POLL_MS);
  }

  function openPanel(): void {
    panelOpen = true;
    closedAt = null;
    touchActivity();
    panel.classList.remove('sa-hidden');
    launcher.classList.add('sa-hidden');
    input.focus();
    void ensureSession().then(ok => {
      if (ok) {
        void poll();
      }
    });
  }

  function closePanel(): void {
    panelOpen = false;
    closedAt = now();
    panel.classList.add('sa-hidden');
    launcher.classList.remove('sa-hidden');
    if (pollTimer !== null) {
      unschedule(pollTimer);
      pollTimer = null;
    }
  }

  launcher.addEventListener('click', () => {
    if (panelOpen) {
      closePanel();
    } else {
      openPanel();
    }
  });

  form.addEventListener('submit', event => {
    event.preventDefault();
    const text = input.value.trim();
    if (text.length === 0 || text.length > 4000 || sending) {
      return;
    }
    input.value = '';
    sending = true;
    sendButton.disabled = true;
    touchActivity();
    appendBubble('customer', text);
    setStatus('Thinking…');
    void (async () => {
      try {
        if (!(await ensureSession())) {
          return;
        }
        const response = await apiFetch('/v1/widget/messages', {
          method: 'POST',
          body: JSON.stringify({ text }),
        });
        if (response.status === 429) {
          const retryAfter = Number(response.headers.get('Retry-After') ?? '30');
          setError(`Too many messages — try again in ${Math.max(1, Math.ceil(retryAfter / 60))} minute(s).`);
          return;
        }
        if (!response.ok) {
          throw new Error(`send_${response.status}`);
        }
        setError('');
        schedulePoll(FAST_POLL_MS);
      } catch {
        setError('Message could not be sent. Please try again.');
      } finally {
        sending = false;
        sendButton.disabled = false;
      }
    })();
  });
}

// Auto-boot when loaded as a classic script with a data-key attribute.
if (typeof document !== 'undefined') {
  const boot = (): void => initSupportWidget();
  if (docReadyState() === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
}

function docReadyState(): string {
  return typeof document === 'undefined' ? 'complete' : document.readyState;
}
