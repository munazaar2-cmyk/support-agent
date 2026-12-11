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
}: {
  channel: ChannelDashboardView;
  canManage: boolean;
  emailConfigured: boolean;
}) {
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <WidgetCard channel={channel} canManage={canManage} />
      <EmailCard channel={channel} canManage={canManage} emailConfigured={emailConfigured} />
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
}: {
  channel: ChannelDashboardView;
  canManage: boolean;
}) {
  const { pending, message, run } = useAction();
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);
  const [origins, setOrigins] = useState(channel.allowedOrigins.join('\n'));

  const snippet = `<script src="https://<your-api-host>/widget.js" data-key="${channel.publicKey ?? ''}" async></script>`;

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
    autoSendMinConfidence: String(channel.autoSendMinConfidence),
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
        autoSendMinConfidence: Number(form.autoSendMinConfidence),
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
              Auto-send confident answers
              <span className="block text-xs text-muted">
                The agent sends its reply without approval when confidence is at or above the
                threshold. Actions still always require approval unless autonomy says otherwise.
              </span>
            </span>
          </label>
          <label className="block text-xs">
            Minimum confidence (0–1)
            <input
              type="number"
              min={0}
              max={1}
              step={0.05}
              value={form.autoSendMinConfidence}
              onChange={e => set({ autoSendMinConfidence: e.target.value })}
              className="mt-1 block w-28 rounded border border-line bg-bg px-2 py-1"
            />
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
