// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { initSupportWidget } from './widget.ts';

beforeEach(() => {
  document.body.innerHTML = '';
  delete window.SupportAgent;
});

const PUBLIC_KEY = `wk_${'a'.repeat(24)}`;
const API = 'https://api.example.com';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

interface FetchCall {
  url: string;
  method: string;
  body?: unknown;
  auth?: string;
}

function makeFetch(script: Array<{ match: (url: string, method: string) => boolean; respond: () => Response | Promise<Response> }>) {
  const calls: FetchCall[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    calls.push({
      url,
      method,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : undefined,
      auth: headers.get('Authorization') ?? undefined,
    });
    for (const step of script) {
      if (step.match(url, method)) {
        return step.respond();
      }
    }
    return jsonResponse({ error: 'unexpected' }, 500);
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls };
}

function boot(options: {
  fetchImpl: typeof fetch;
  schedule?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  unschedule?: (handle: ReturnType<typeof setTimeout>) => void;
}) {
  initSupportWidget({
    apiBase: API,
    publicKey: PUBLIC_KEY,
    doc: document,
    storage: null,
    fetchImpl: options.fetchImpl,
    schedule: options.schedule,
    unschedule: options.unschedule,
    now: () => 1_000_000,
  });
  const host = document.getElementById('sa-widget-host');
  const shadow = host?.shadowRoot;
  if (!shadow) {
    throw new Error('widget shadow root missing');
  }
  return shadow;
}

function sessionThenPoll(extra: Parameters<typeof makeFetch>[0] = []) {
  return makeFetch([
    {
      match: (url, method) => url.includes('/v1/widget/sessions') && method === 'POST',
      respond: () => jsonResponse({ sessionToken: 'tok-1', expiresAt: Date.now() + 60_000, verified: false }),
    },
    {
      match: (url, method) => url.includes('/v1/widget/messages') && method === 'GET',
      respond: () => jsonResponse({ messages: [], state: 'idle' }),
    },
    ...extra,
  ]);
}

describe('support widget', () => {
  it('renders a launcher inside a shadow root and opens a panel on click', () => {
    const { fetchImpl } = sessionThenPoll();
    const shadow = boot({ fetchImpl });
    const launcher = shadow.querySelector('.sa-launcher') as HTMLButtonElement;
    expect(launcher).not.toBeNull();
    const panel = shadow.querySelector('.sa-panel') as HTMLElement;
    expect(panel.classList.contains('sa-hidden')).toBe(true);
    launcher.click();
    expect(panel.classList.contains('sa-hidden')).toBe(false);
  });

  it('creates a session with the public key and session id', async () => {
    const { fetchImpl, calls } = sessionThenPoll();
    boot({ fetchImpl });
    const launcher = document.getElementById('sa-widget-host')?.shadowRoot?.querySelector('.sa-launcher') as HTMLButtonElement;
    launcher.click();
    await vi.waitFor(() => {
      expect(calls.some(c => c.url.includes('/v1/widget/sessions'))).toBe(true);
    });
    const sessionCall = calls.find(c => c.url.includes('/v1/widget/sessions'));
    expect(sessionCall?.method).toBe('POST');
    expect(sessionCall?.url).toContain(`key=${PUBLIC_KEY}`);
    expect(sessionCall?.body).toMatchObject({ publicKey: PUBLIC_KEY });
    expect(typeof (sessionCall?.body as { sessionId?: string }).sessionId).toBe('string');
  });

  it('sends a message as text and renders the customer bubble via textContent', async () => {
    const { fetchImpl, calls } = sessionThenPoll([
      {
        match: (url, method) => url.includes('/v1/widget/messages') && method === 'POST',
        respond: () => jsonResponse({ ok: true, ticketId: 't-1' }),
      },
    ]);
    boot({ fetchImpl });
    const shadow = document.getElementById('sa-widget-host')?.shadowRoot;
    const launcher = shadow?.querySelector('.sa-launcher') as HTMLButtonElement;
    launcher.click();
    await vi.waitFor(() => {
      expect(calls.some(c => c.url.includes('/sessions'))).toBe(true);
    });
    const input = shadow?.querySelector('.sa-input') as HTMLInputElement;
    input.value = '<img src=x onerror=alert(1)> hello';
    const form = shadow?.querySelector('.sa-form') as HTMLFormElement;
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => {
      expect(calls.some(c => c.method === 'POST' && c.url.includes('/v1/widget/messages'))).toBe(true);
    });
    const post = calls.find(c => c.method === 'POST' && c.url.includes('/v1/widget/messages'));
    expect(post?.body).toEqual({ text: '<img src=x onerror=alert(1)> hello' });
    expect(post?.auth).toBe('Bearer tok-1');
    // The bubble must be a text node — no injected markup.
    const bubbles = [...(shadow?.querySelectorAll('.sa-msg-customer') ?? [])];
    const last = bubbles[bubbles.length - 1];
    expect(last?.textContent).toBe('<img src=x onerror=alert(1)> hello');
    expect(last?.querySelector('img')).toBeNull();
  });

  it('polls for agent replies and renders them', async () => {
    let pollCount = 0;
    const { fetchImpl, calls } = makeFetch([
      {
        match: (url, method) => url.includes('/sessions') && method === 'POST',
        respond: () => jsonResponse({ sessionToken: 'tok-1', expiresAt: Date.now() + 60_000, verified: false }),
      },
      {
        match: (url, method) => url.includes('/v1/widget/messages') && method === 'GET',
        respond: () => {
          pollCount += 1;
          return pollCount === 1
            ? jsonResponse({ messages: [{ id: 'm-1', body: 'Agent reply here', createdAt: new Date().toISOString() }], state: 'idle' })
            : jsonResponse({ messages: [], state: 'idle' });
        },
      },
      {
        match: (url, method) => url.includes('/v1/widget/messages') && method === 'POST',
        respond: () => jsonResponse({ ok: true, ticketId: 't-1' }),
      },
    ]);
    // First create a ticket so poll returns messages: the poll endpoint is
    // session-scoped; our fake returns the agent message regardless.
    boot({ fetchImpl });
    const shadow = document.getElementById('sa-widget-host')?.shadowRoot;
    (shadow?.querySelector('.sa-launcher') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      expect(calls.some(c => c.method === 'GET' && c.url.includes('/v1/widget/messages'))).toBe(true);
    });
    const agentBubble = [...(shadow?.querySelectorAll('.sa-msg-agent') ?? [])]
      .find(el => el.textContent === 'Agent reply here');
    expect(agentBubble).toBeDefined();
  });

  it('applies tenant branding from the session response', async () => {
    const { fetchImpl } = makeFetch([
      {
        match: (url, method) => url.includes('/v1/widget/sessions') && method === 'POST',
        respond: () =>
          jsonResponse({
            sessionToken: 'tok-1',
            expiresAt: Date.now() + 60_000,
            verified: false,
            widget: {
              title: 'Acme Help',
              welcomeMessage: 'Welcome to Acme support!',
              themeColor: '#0f766e',
            },
          }),
      },
      {
        match: (url, method) => url.includes('/v1/widget/messages') && method === 'GET',
        respond: () => jsonResponse({ messages: [], state: 'idle' }),
      },
    ]);
    boot({ fetchImpl });
    const host = document.getElementById('sa-widget-host') as HTMLElement;
    const shadow = host.shadowRoot;
    await vi.waitFor(() => {
      expect(host.style.getPropertyValue('--sa-primary')).toBe('#0f766e');
    });
    expect(shadow?.querySelector('.sa-header-title')?.textContent).toBe('Acme Help');
    expect(shadow?.querySelector('.sa-avatar')?.textContent).toBe('A');
    (shadow?.querySelector('.sa-launcher') as HTMLButtonElement).click();
    const welcome = [...(shadow?.querySelectorAll('.sa-msg-agent') ?? [])]
      .find(el => el.textContent === 'Welcome to Acme support!');
    expect(welcome).toBeDefined();
  });

  it('ignores an invalid theme color from the session response', async () => {
    const { fetchImpl } = makeFetch([
      {
        match: (url, method) => url.includes('/v1/widget/sessions') && method === 'POST',
        respond: () =>
          jsonResponse({
            sessionToken: 'tok-1',
            expiresAt: Date.now() + 60_000,
            verified: false,
            widget: { title: null, welcomeMessage: null, themeColor: 'red; } body { display:none' },
          }),
      },
      {
        match: (url, method) => url.includes('/v1/widget/messages') && method === 'GET',
        respond: () => jsonResponse({ messages: [], state: 'idle' }),
      },
    ]);
    const host = boot({ fetchImpl });
    await vi.waitFor(() => {
      expect(host.querySelector('.sa-launcher')).not.toBeNull();
    });
    await new Promise(resolve => setTimeout(resolve, 20));
    const el = document.getElementById('sa-widget-host') as HTMLElement;
    expect(el.style.getPropertyValue('--sa-primary')).toBe('');
  });

  it('includes the identity token in the session request when provided', async () => {
    window.SupportAgent = { identityToken: 'host-signed-jwt' };
    try {
      const { fetchImpl, calls } = sessionThenPoll();
      boot({ fetchImpl });
      const launcher = document.getElementById('sa-widget-host')?.shadowRoot?.querySelector('.sa-launcher') as HTMLButtonElement;
      launcher.click();
      await vi.waitFor(() => {
        expect(calls.some(c => c.url.includes('/sessions'))).toBe(true);
      });
      const sessionCall = calls.find(c => c.url.includes('/sessions'));
      expect(sessionCall?.body).toMatchObject({ identityToken: 'host-signed-jwt' });
    } finally {
      delete window.SupportAgent;
    }
  });
});
