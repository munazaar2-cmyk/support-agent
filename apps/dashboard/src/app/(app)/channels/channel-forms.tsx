'use client';

import { useState, useTransition } from 'react';
import type { ChannelDashboardView } from '@support-agent/db';
import { Card } from '../../../components/ui.tsx';
import {
  rotateInboundSecretAction,
  rotateWidgetSecretAction,
  updateChannelSettingsAction,
} from '../actions.ts';

export function ChannelForms({
  channel,
  canManage,
  emailConfigured,
  apiBaseUrl,
}: {
  channel: ChannelDashboardView;
  canManage: boolean;
  emailConfigured: boolean;
  apiBaseUrl: string | null;
}) {
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="min-w-0"><WidgetCard channel={channel} canManage={canManage} apiBaseUrl={apiBaseUrl} /></div>
      <div className="min-w-0"><EmailCard channel={channel} canManage={canManage} emailConfigured={emailConfigured} /></div>
    </div>
  );
}

function useAction() {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const run = (fn: () => Promise<{ ok: boolean; message?: string; data?: unknown }>) => {
    setMessage(null);
    startTransition(async () => {
      const result = await fn();
      setMessage(result.ok ? (result.message ?? 'Saved.') : (result.message ?? 'Failed.'));
    });
    return { pending, message };
  };
  return { pending, message, run, setMessage };
}

function WidgetCard({
  channel,
  canManage,
  apiBaseUrl,
}: {
  channel: ChannelDashboardView;
  canManage: boolean;
  apiBaseUrl: string | null;
}) {
  const { pending, message, run } = useAction();
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);
  const [origins, setOrigins] = useState(channel.allowedOrigins.join('\n'));
  const [widgetForm, setWidgetForm] = useState({
    themeColor: channel.widgetThemeColor ?? '#4f46e5',
    title: channel.widgetTitle ?? '',
    welcomeMessage: channel.widgetWelcomeMessage ?? '',
  });

  const apiHost = (apiBaseUrl ?? 'https://<your-api-host>').replace(/\/+$/, '');
  const snippet = `<script src="${apiHost}/widget.js" data-key="${channel.publicKey ?? ''}" async></script>`;
  const previewColor = /^#[0-9a-fA-F]{6}$/.test(widgetForm.themeColor) ? widgetForm.themeColor : '#4f46e5';
  const previewTitle = widgetForm.title.trim() === '' ? 'Support' : widgetForm.title.trim();
  const previewWelcome =
    widgetForm.welcomeMessage.trim() === ''
      ? 'Hi there! How can we help you today?'
      : widgetForm.welcomeMessage.trim();

  return (
    <Card>
      <h2 className="mb-3 text-sm font-semibold">Chat widget</h2>
      <dl className="space-y-2 text-sm">
        <div>
          <dt className="text-xs text-muted">Public key</dt>
          <dd className="font-mono text-xs">{channel.publicKey ?? '—'}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Embed snippet</dt>
          <dd>
            <pre className="overflow-x-auto rounded bg-bg p-2 text-xs">{snippet}</pre>
          </dd>
        </div>
      </dl>

      {canManage ? (
        <>
          <label className="mt-3 block text-xs">
            Allowed origins (one https URL per line; localhost allowed outside production)
            <textarea
              value={origins}
              onChange={e => setOrigins(e.target.value)}
              rows={3}
              className="mt-1 block w-full rounded border border-line bg-bg px-2 py-1 font-mono text-xs"
            />
          </label>
          <button
            type="button"
            disabled={pending}
            onClick={() =>
              run(() =>
                updateChannelSettingsAction({
                  allowedOrigins: origins.split('\n').map(o => o.trim()).filter(Boolean),
                }),
              )
            }
            className="mt-2 rounded bg-accent px-3 py-1.5 text-sm text-accent-fg disabled:opacity-50"
          >
            Save origins
          </button>
          <div className="mt-4 border-t border-line pt-3">
            <p className="mb-2 text-xs font-medium">Appearance</p>
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="text-xs">
                Theme color
                <span className="mt-1 flex items-center gap-2">
                  <input
                    type="color"
                    value={previewColor}
                    onChange={e => setWidgetForm(f => ({ ...f, themeColor: e.target.value }))}
                    className="h-8 w-10 cursor-pointer rounded border border-line bg-bg p-0.5"
                    aria-label="Theme color picker"
                  />
                  <input
                    value={widgetForm.themeColor}
                    onChange={e => setWidgetForm(f => ({ ...f, themeColor: e.target.value }))}
                    placeholder="#4f46e5"
                    className="block w-full rounded border border-line bg-bg px-2 py-1 font-mono"
                    aria-label="Theme color hex"
                  />
                </span>
              </label>
              <label className="text-xs">
                Chat title
                <input
                  value={widgetForm.title}
                  onChange={e => setWidgetForm(f => ({ ...f, title: e.target.value }))}
                  maxLength={60}
                  placeholder="Support"
                  className="mt-1 block w-full rounded border border-line bg-bg px-2 py-1"
                />
              </label>
            </div>
            <label className="mt-2 block text-xs">
              Welcome message
              <input
                value={widgetForm.welcomeMessage}
                onChange={e => setWidgetForm(f => ({ ...f, welcomeMessage: e.target.value }))}
                maxLength={300}
                placeholder="Hi there! How can we help you today?"
                className="mt-1 block w-full rounded border border-line bg-bg px-2 py-1"
              />
            </label>
            <button
              type="button"
              disabled={pending}
              onClick={() =>
                run(() =>
                  updateChannelSettingsAction({
                    widgetThemeColor: widgetForm.themeColor.trim() === '' ? null : widgetForm.themeColor.trim(),
                    widgetTitle: widgetForm.title.trim() === '' ? null : widgetForm.title.trim(),
                    widgetWelcomeMessage:
                      widgetForm.welcomeMessage.trim() === '' ? null : widgetForm.welcomeMessage.trim(),
                  }),
                )
              }
              className="mt-2 rounded border border-line px-3 py-1.5 text-sm hover:bg-bg disabled:opacity-50"
            >
              Save appearance
            </button>

            <div className="mt-3 rounded-lg border border-line p-3">
              <p className="mb-2 text-xs text-muted">Preview</p>
              <div className="overflow-hidden rounded-xl border border-line shadow-sm" style={{ maxWidth: 280 }}>
                <div
                  className="flex items-center gap-2 px-3 py-2.5 text-white"
                  style={{ background: `linear-gradient(135deg, ${previewColor}, ${previewColor})` }}
                >
                  <div className="flex h-8 w-8 items-center justify-center rounded-full bg-white/20 text-sm font-bold">
                    {previewTitle.charAt(0).toUpperCase()}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold">{previewTitle}</div>
                    <div className="text-[11px] opacity-85">We typically reply within a few minutes</div>
                  </div>
                  <span className="text-sm">✕</span>
                </div>
                <div className="space-y-2 bg-slate-50 p-3">
                  <div className="max-w-[85%] rounded-2xl rounded-bl-md border border-line bg-white px-3 py-2 text-xs shadow-sm">
                    {previewWelcome}
                  </div>
                  <div className="ml-auto max-w-[85%] rounded-2xl rounded-br-md px-3 py-2 text-xs text-white" style={{ background: previewColor }}>
                    How do I reset my password?
                  </div>
                </div>
                <div className="flex items-center gap-2 border-t border-line bg-white px-3 py-2">
                  <div className="flex-1 rounded-full border border-line px-3 py-1.5 text-xs text-muted">Type your message…</div>
                  <div className="flex h-8 w-8 items-center justify-center rounded-full text-white" style={{ background: previewColor }}>
                    ➤
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="mt-4 border-t border-line pt-3">
            <p className="text-xs text-muted">
              Rotating the identity secret invalidates existing signed identity tokens.
            </p>
            <button
              type="button"
              disabled={pending}
              onClick={() =>
                run(async () => {
                  const result = await rotateWidgetSecretAction();
                  if (result.ok && result.data && typeof result.data === 'object') {
                    setRevealedSecret(
                      String((result.data as { widgetSecret?: string }).widgetSecret ?? ''),
                    );
                  }
                  return result;
                })
              }
              className="mt-1 rounded border border-line px-3 py-1.5 text-sm hover:bg-bg disabled:opacity-50"
            >
              Rotate identity secret
            </button>
            {revealedSecret ? (
              <p className="mt-2 rounded border border-warn bg-warn/10 p-2 font-mono text-xs">
                Shown once — store it now: {revealedSecret}
              </p>
            ) : null}
          </div>
        </>
      ) : null}
      {message ? (
        <p role="status" className="mt-2 text-xs text-muted">{message}</p>
      ) : null}
    </Card>
  );
}

function EmailCard({
  channel,
  canManage,
  emailConfigured,
}: {
  channel: ChannelDashboardView;
  canManage: boolean;
  emailConfigured: boolean;
}) {
  const { pending, message, run } = useAction();
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);
  const [form, setForm] = useState({
    fromName: channel.fromName ?? '',
    fromAddress: channel.fromAddress ?? '',
    replyToDomain: channel.replyToDomain ?? '',
    notifyEmail: channel.notifyEmail ?? '',
    autoSendAnswers: channel.autoSendAnswers,
    handoffAcknowledgement: channel.handoffAcknowledgement,
    emailIdentityAllowsActions: channel.emailIdentityAllowsActions,
  });
  const set = (patch: Partial<typeof form>) => setForm(f => ({ ...f, ...patch }));

  const inboundAddress =
    channel.replyToDomain && channel.inboundEmailToken
      ? `support+${channel.inboundEmailToken}@${channel.replyToDomain}`
      : null;
  const webhookPath = channel.inboundEmailToken
    ? `/v1/inbound/email/${channel.inboundEmailToken}`
    : null;

  const save = () =>
    run(() =>
      updateChannelSettingsAction({
        fromName: form.fromName.trim() === '' ? null : form.fromName.trim(),
        fromAddress: form.fromAddress.trim() === '' ? null : form.fromAddress.trim(),
        replyToDomain: form.replyToDomain.trim() === '' ? null : form.replyToDomain.trim(),
        notifyEmail: form.notifyEmail.trim() === '' ? null : form.notifyEmail.trim(),
        autoSendAnswers: form.autoSendAnswers,
        handoffAcknowledgement: form.handoffAcknowledgement,
        emailIdentityAllowsActions: form.emailIdentityAllowsActions,
      }),
    );

  return (
    <Card>
      <h2 className="mb-3 text-sm font-semibold">Inbound email</h2>
      {!emailConfigured ? (
        <p className="mb-3 rounded border border-warn bg-warn/10 p-2 text-xs">
          Email sending is not configured (POSTMARK_SERVER_TOKEN is not set on the API).
          Inbound parsing still works; outbound replies will queue and fail until it is.
        </p>
      ) : null}
      <dl className="space-y-2 text-sm">
        <div>
          <dt className="text-xs text-muted">Inbound address</dt>
          <dd className="font-mono text-xs">{inboundAddress ?? '—'}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Webhook path</dt>
          <dd className="font-mono text-xs">{webhookPath ?? '—'}</dd>
        </div>
      </dl>

      <div className="mt-3 rounded border border-line p-2 text-xs">
        <p className="mb-1 font-medium">Setup checklist</p>
        <ul className="space-y-1">
          <li className={channel.replyToDomain && channel.inboundEmailToken ? 'text-success' : 'text-muted'}>
            {channel.replyToDomain && channel.inboundEmailToken ? '✓' : '·'} Inbound address ready — point your email provider&apos;s inbound parse webhook at the API host + webhook path above
          </li>
          <li className={channel.fromAddress ? 'text-success' : 'text-muted'}>
            {channel.fromAddress ? '✓' : '·'} Sender identity set (from address below)
          </li>
          <li className={emailConfigured ? 'text-success' : 'text-warn'}>
            {emailConfigured ? '✓' : '!'} Outbound sending {emailConfigured ? 'configured' : 'not configured on the server'}
          </li>
        </ul>
        <p className="mt-2 text-muted">
          To go live: set a reply-to domain, save, then configure your email provider to POST
          parsed messages to <code className="font-mono">{webhookPath ?? '/v1/inbound/email/…'}</code>.
          Customers emailing the inbound address get a ticket just like widget chats.
        </p>
      </div>

      {canManage ? (
        <div className="mt-4 space-y-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="text-xs">
              Sender name
              <input
                value={form.fromName}
                onChange={e => set({ fromName: e.target.value })}
                className="mt-1 block w-full rounded border border-line bg-bg px-2 py-1"
              />
            </label>
            <label className="text-xs">
              From address
              <input
                value={form.fromAddress}
                onChange={e => set({ fromAddress: e.target.value })}
                placeholder="support@your-domain.com"
                className="mt-1 block w-full rounded border border-line bg-bg px-2 py-1"
              />
            </label>
            <label className="text-xs">
              Reply-to domain
              <input
                value={form.replyToDomain}
                onChange={e => set({ replyToDomain: e.target.value })}
                placeholder="replies.your-domain.com"
                className="mt-1 block w-full rounded border border-line bg-bg px-2 py-1"
              />
            </label>
            <label className="text-xs">
              Notification email
              <input
                value={form.notifyEmail}
                onChange={e => set({ notifyEmail: e.target.value })}
                className="mt-1 block w-full rounded border border-line bg-bg px-2 py-1"
              />
            </label>
          </div>

          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              checked={form.autoSendAnswers}
              onChange={e => set({ autoSendAnswers: e.target.checked })}
              className="mt-1"
            />
            <span>
              Auto-send agent answers
              <span className="block text-xs text-muted">
                The agent&apos;s answers and clarifying questions go straight to the customer.
                Turn this off to review every reply before it sends. Account actions always
                follow the autonomy settings on the Autonomy page.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              checked={form.handoffAcknowledgement}
              onChange={e => set({ handoffAcknowledgement: e.target.checked })}
              className="mt-1"
            />
            <span>
              Acknowledge handoffs
              <span className="block text-xs text-muted">
                Send a short "a human will take it from here" reply when the agent hands off.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              checked={form.emailIdentityAllowsActions}
              onChange={e => set({ emailIdentityAllowsActions: e.target.checked })}
              className="mt-1"
            />
            <span>
              Allow account actions for email senders
              <span className="block text-xs text-danger">
                Warning: email sender addresses are not strongly verified. With this on, anyone
                who can send mail as a customer may trigger account actions. Keep it off unless
              you trust your inbound domain.
              </span>
            </span>
          </label>

          <div className="flex gap-2">
            <button
              type="button"
              disabled={pending}
              onClick={save}
              className="rounded bg-accent px-3 py-1.5 text-sm text-accent-fg disabled:opacity-50"
            >
              Save email settings
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() =>
                run(async () => {
                  const result = await rotateInboundSecretAction();
                  if (result.ok && result.data && typeof result.data === 'object') {
                    setRevealedSecret(
                      String((result.data as { inboundSecret?: string }).inboundSecret ?? ''),
                    );
                  }
                  return result;
                })
              }
              className="rounded border border-line px-3 py-1.5 text-sm hover:bg-bg disabled:opacity-50"
            >
              Rotate inbound secret
            </button>
          </div>
          {revealedSecret ? (
            <p className="rounded border border-warn bg-warn/10 p-2 font-mono text-xs">
              Shown once — store it now: {revealedSecret}
            </p>
          ) : null}
        </div>
      ) : (
        <p className="mt-3 text-xs text-muted">Only the workspace owner can change channels.</p>
      )}
      {message ? (
        <p role="status" className="mt-2 text-xs text-muted">{message}</p>
      ) : null}
    </Card>
  );
}
