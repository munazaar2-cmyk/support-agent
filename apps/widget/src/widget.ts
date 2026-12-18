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
  widget?: {
    title: string | null;
    welcomeMessage: string | null;
    themeColor: string | null;
  } | null;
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

const FAST_POLL_MS = 2_000;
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
      width: 58px; height: 58px; border-radius: 50%; border: 0; cursor: pointer;
      background: linear-gradient(135deg, var(--sa-primary, #4f46e5), var(--sa-primary-2, #7c3aed));
      box-shadow: 0 6px 20px rgba(79,70,229,.4); transition: transform .15s ease, box-shadow .15s ease; }
    .sa-launcher:hover { transform: scale(1.06); box-shadow: 0 8px 24px rgba(79,70,229,.5); }
    .sa-launcher:active { transform: scale(.97); }
    .sa-launcher::after { content: ''; position: absolute; inset: 0; margin: auto;
      width: 26px; height: 26px;
      background: #fff; -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M20 2H4a2 2 0 0 0-2 2v18l4-4h14a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2zm-2 12H6v-2h12v2zm0-3H6V9h12v2zm0-3H6V6h12v2z'/%3E%3C/svg%3E") center/contain no-repeat;
      mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M20 2H4a2 2 0 0 0-2 2v18l4-4h14a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2zm-2 12H6v-2h12v2zm0-3H6V9h12v2zm0-3H6V6h12v2z'/%3E%3C/svg%3E") center/contain no-repeat; }
    .sa-panel { position: fixed; right: 20px; bottom: 90px; z-index: 2147483000;
      width: 360px; max-width: calc(100vw - 40px); height: 500px; max-height: calc(100vh - 120px);
      display: flex; flex-direction: column; background: #fff; color: #111827;
      border: 1px solid #e5e7eb; border-radius: 16px; overflow: hidden;
      box-shadow: 0 12px 40px rgba(15,23,42,.22);
      font-family: system-ui, -apple-system, 'Segoe UI', sans-serif; font-size: 14px; }
    .sa-hidden { display: none !important; }
    .sa-header { display: flex; align-items: center; gap: 10px; padding: 12px 14px;
      background: linear-gradient(135deg, var(--sa-primary, #4f46e5), var(--sa-primary-2, #7c3aed)); color: #fff; }
    .sa-avatar { width: 34px; height: 34px; border-radius: 50%; flex: none;
      background: rgba(255,255,255,.2); display: flex; align-items: center; justify-content: center;
      font-weight: 700; font-size: 15px; }
    .sa-header-text { flex: 1; min-width: 0; }
    .sa-header-title { font-weight: 600; font-size: 14px; line-height: 1.2; }
    .sa-header-sub { font-size: 11px; opacity: .85; line-height: 1.3; }
    .sa-close { border: 0; background: rgba(255,255,255,.15); color: #fff; width: 28px; height: 28px;
      border-radius: 8px; cursor: pointer; font-size: 16px; line-height: 1; flex: none; }
    .sa-close:hover { background: rgba(255,255,255,.28); }
    .sa-log { flex: 1; overflow-y: auto; padding: 14px 12px; display: flex; flex-direction: column; gap: 8px;
      background: #f8fafc; }
    .sa-msg { max-width: 82%; padding: 9px 13px; border-radius: 16px; white-space: pre-wrap;
      word-break: break-word; line-height: 1.45; box-shadow: 0 1px 2px rgba(15,23,42,.06); }
    .sa-msg-customer { align-self: flex-end; background: linear-gradient(135deg, var(--sa-primary, #4f46e5), var(--sa-primary-2, #6366f1));
      color: #fff; border-bottom-right-radius: 4px; }
    .sa-msg-agent { align-self: flex-start; background: #fff; color: #111827;
      border: 1px solid #e5e7eb; border-bottom-left-radius: 4px; }
    .sa-status { align-self: center; color: #6b7280; font-size: 12px; padding: 4px;
      display: flex; align-items: center; gap: 6px; }
    .sa-status::before { content: ''; width: 6px; height: 6px; border-radius: 50%;
      background: #a5b4fc; animation: sa-pulse 1.2s ease-in-out infinite; }
    @keyframes sa-pulse { 0%,100% { opacity: .3; } 50% { opacity: 1; } }
    .sa-error { align-self: center; color: #b91c1c; font-size: 12px; padding: 4px; text-align: center; }
    .sa-form { display: flex; gap: 8px; padding: 10px 12px; border-top: 1px solid #e5e7eb; background: #fff; }
    .sa-input { flex: 1; border: 1px solid #d1d5db; border-radius: 999px; padding: 9px 14px;
      font-size: 14px; outline: none; transition: border-color .15s ease, box-shadow .15s ease; }
    .sa-input:focus { border-color: var(--sa-primary, #6366f1); box-shadow: 0 0 0 3px rgba(99,102,241,.15); }
    .sa-send { border: 0; border-radius: 50%; width: 38px; height: 38px; flex: none; cursor: pointer;
      background: linear-gradient(135deg, var(--sa-primary, #4f46e5), var(--sa-primary-2, #7c3aed));
      box-shadow: 0 2px 8px rgba(79,70,229,.35); transition: transform .12s ease; }
    .sa-send:hover { transform: scale(1.06); }
    .sa-send:disabled { opacity: .5; cursor: default; transform: none; }
    .sa-send::after { content: ''; display: block; width: 16px; height: 16px; margin: 11px auto 0;
      background: #fff; -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M2.01 21L23 12 2.01 3 2 10l15 2-15 2z'/%3E%3C/svg%3E") center/contain no-repeat;
      mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M2.01 21L23 12 2.01 3 2 10l15 2-15 2z'/%3E%3C/svg%3E") center/contain no-repeat; }
    .sa-footer { padding: 6px; text-align: center; font-size: 10px; color: #9ca3af;
      border-top: 1px solid #f3f4f6; background: #fff; }
  `;
  shadow.appendChild(style);

  const launcher = doc.createElement('button');
  launcher.className = 'sa-launcher';
  launcher.type = 'button';
  launcher.setAttribute('aria-label', 'Open support chat');

  const panel = doc.createElement('div');
  panel.className = 'sa-panel sa-hidden';
  const header = doc.createElement('div');
  header.className = 'sa-header';
  const avatar = doc.createElement('div');
  avatar.className = 'sa-avatar';
  avatar.textContent = 'S';
  const headerText = doc.createElement('div');
  headerText.className = 'sa-header-text';
  const headerTitle = doc.createElement('div');
  headerTitle.className = 'sa-header-title';
  headerTitle.textContent = 'Support';
  const headerSub = doc.createElement('div');
  headerSub.className = 'sa-header-sub';
  headerSub.textContent = 'We typically reply within a few minutes';
  headerText.appendChild(headerTitle);
  headerText.appendChild(headerSub);
  const closeButton = doc.createElement('button');
  closeButton.className = 'sa-close';
  closeButton.type = 'button';
  closeButton.setAttribute('aria-label', 'Close chat');
  closeButton.textContent = '✕';
  header.appendChild(avatar);
  header.appendChild(headerText);
  header.appendChild(closeButton);
  const log = doc.createElement('div');
  log.className = 'sa-log';
  const statusLine = doc.createElement('div');
  statusLine.className = 'sa-status sa-hidden';
  statusLine.textContent = 'Thinking…';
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
  sendButton.setAttribute('aria-label', 'Send message');
  form.appendChild(input);
  form.appendChild(sendButton);
  const footer = doc.createElement('div');
  footer.className = 'sa-footer';
  footer.textContent = 'Powered by Support Agent';
  panel.appendChild(header);
  panel.appendChild(log);
  panel.appendChild(statusLine);
  panel.appendChild(errorLine);
  panel.appendChild(form);
  panel.appendChild(footer);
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

  function appendBubble(kind: 'customer' | 'agent' | 'status' | 'error', text: string): HTMLElement {
    const el = doc.createElement('div');
    el.className = kind === 'customer' || kind === 'agent' ? `sa-msg sa-msg-${kind}` : `sa-${kind}`;
    el.textContent = text;
    log.appendChild(el);
    log.scrollTop = log.scrollHeight;
    return el;
  }

  function setStatus(text: string): void {
    statusLine.textContent = text || 'Thinking…';
    statusLine.classList.toggle('sa-hidden', text.length === 0);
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
        widgetConfig = data.widget ?? null;
        applyWidgetConfig();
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

  let welcomed = false;
  let welcomeBubble: HTMLElement | null = null;
  let widgetConfig: NonNullable<SessionResponse['widget']> | null = null;
  let welcomeText: string | null = null;

  function shadeColor(hex: string, amount: number): string {
    const n = parseInt(hex.slice(1), 16);
    const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
    const r = clamp(((n >> 16) & 0xff) + amount);
    const g = clamp(((n >> 8) & 0xff) + amount);
    const b = clamp((n & 0xff) + amount);
    return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`;
  }

  function applyWidgetConfig(): void {
    const cfg = widgetConfig;
    if (!cfg) {
      return;
    }
    if (cfg.themeColor && /^#[0-9a-fA-F]{6}$/.test(cfg.themeColor)) {
      host.style.setProperty('--sa-primary', cfg.themeColor);
      host.style.setProperty('--sa-primary-2', shadeColor(cfg.themeColor, -24));
    }
    if (cfg.title && cfg.title.trim().length > 0) {
      headerTitle.textContent = cfg.title.trim();
      avatar.textContent = cfg.title.trim().charAt(0).toUpperCase();
    }
    if (cfg.welcomeMessage && cfg.welcomeMessage.trim().length > 0) {
      welcomeText = cfg.welcomeMessage.trim();
      if (welcomeBubble) {
        welcomeBubble.textContent = welcomeText;
      }
    }
  }

  function openPanel(): void {
    panelOpen = true;
    closedAt = null;
    touchActivity();
    panel.classList.remove('sa-hidden');
    launcher.classList.add('sa-hidden');
    input.focus();
    if (!welcomed) {
      welcomed = true;
      welcomeBubble = appendBubble('agent', welcomeText ?? 'Hi there! How can we help you today?');
    }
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

  closeButton.addEventListener('click', closePanel);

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

  // Warm the session in the background so branding (title, color, welcome
  // message) is applied before the visitor opens the chat.
  void ensureSession();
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
