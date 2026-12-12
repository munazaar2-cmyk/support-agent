'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { Badge, Card } from '../../../components/ui.tsx';
import {
  applyCustomersCsvAction,
  ingestDocUrlsAction,
  previewCustomersCsvAction,
  uploadDocFilesAction,
} from '../actions.ts';
import {
  launchTenantAction,
  onboardingStatusAction,
  pauseTenantAction,
  testChatAction,
  updateWorkspaceNameAction,
  type OnboardingStatus,
} from './actions.ts';

interface WizardProps {
  tenantName: string;
  launchStatus: 'draft' | 'live';
  documentCount: number;
  customerCount: number;
  hasActivePolicy: boolean;
  activePolicyVersion: number | null;
  activeRulesJson: string;
  channel: {
    configured: boolean;
    publicKey: string | null;
    allowedOrigins: string[];
    fromAddress: string | null;
    replyToDomain: string | null;
    inboundEmailToken: string | null;
  };
  isOwner: boolean;
  canManage: boolean;
}

const STEPS = [
  'Company',
  'Docs',
  'Policy',
  'Customers',
  'Extra docs',
  'Test chat',
  'Channels',
  'Launch',
] as const;

const inputClass =
  'mt-1 w-full rounded border border-line bg-bg px-2 py-1.5 text-sm';
const primaryBtn =
  'rounded bg-accent px-3 py-1.5 text-sm font-medium text-accent-fg disabled:opacity-50';
const ghostBtn =
  'rounded border border-line px-3 py-1.5 text-sm hover:bg-bg disabled:opacity-50';

export function OnboardingWizard(props: WizardProps) {
  const [step, setStep] = useState(0);
  const [status, setStatus] = useState<OnboardingStatus>({
    tenantName: props.tenantName,
    launchStatus: props.launchStatus,
    documentCount: props.documentCount,
    customerCount: props.customerCount,
    hasActivePolicy: props.hasActivePolicy,
  });

  // Live progress: poll while the wizard is open so queued URL ingestion
  // and background jobs show up without a manual refresh.
  useEffect(() => {
    const timer = setInterval(() => {
      void onboardingStatusAction().then(s => {
        if (s) setStatus(s);
      });
    }, 4000);
    return () => clearInterval(timer);
  }, []);

  const requirementsMet = status.documentCount > 0 && status.hasActivePolicy;

  return (
    <div className="space-y-6">
      <ol className="flex flex-wrap gap-2" aria-label="Onboarding steps">
        {STEPS.map((label, i) => {
          const done =
            (i === 0 && status.tenantName.trim().length > 0) ||
            (i === 1 && status.documentCount > 0) ||
            (i === 2 && status.hasActivePolicy) ||
            (i === 3 && status.customerCount > 0) ||
            (i === 7 && status.launchStatus === 'live');
          const active = i === step;
          return (
            <li key={label}>
              <button
                type="button"
                onClick={() => setStep(i)}
                aria-current={active ? 'step' : undefined}
                className={`rounded-full px-3 py-1 text-xs font-medium ${
                  active
                    ? 'bg-accent text-accent-fg'
                    : done
                      ? 'bg-success/15 text-success'
                      : 'bg-bg text-muted hover:text-fg'
                }`}
              >
                {i + 1}. {label}
                {done ? ' ✓' : ''}
              </button>
            </li>
          );
        })}
      </ol>

      {step === 0 ? <CompanyStep name={status.tenantName} canManage={props.canManage} onSaved={setStatus} /> : null}
      {step === 1 ? <DocsStep kind="primary" canManage={props.canManage} onChanged={() => void onboardingStatusAction().then(s => s && setStatus(s))} /> : null}
      {step === 2 ? (
        <PolicyStep
          activeRulesJson={props.activeRulesJson}
          activeVersion={props.activePolicyVersion}
        />
      ) : null}
      {step === 3 ? <CustomersStep canManage={props.canManage} count={status.customerCount} onChanged={() => void onboardingStatusAction().then(s => s && setStatus(s))} /> : null}
      {step === 4 ? <DocsStep kind="extra" canManage={props.canManage} onChanged={() => void onboardingStatusAction().then(s => s && setStatus(s))} /> : null}
      {step === 5 ? <TestChatStep /> : null}
      {step === 6 ? <ChannelsStep channel={props.channel} /> : null}
      {step === 7 ? (
        <LaunchStep
          status={status}
          requirementsMet={requirementsMet}
          isOwner={props.isOwner}
          onChanged={setStatus}
        />
      ) : null}

      <div className="flex justify-between">
        <button
          type="button"
          className={ghostBtn}
          disabled={step === 0}
          onClick={() => setStep(s => Math.max(0, s - 1))}
        >
          Back
        </button>
        <button
          type="button"
          className={primaryBtn}
          disabled={step === STEPS.length - 1}
          onClick={() => setStep(s => Math.min(STEPS.length - 1, s + 1))}
        >
          Next
        </button>
      </div>
    </div>
  );
}

function CompanyStep({
  name,
  canManage,
  onSaved,
}: {
  name: string;
  canManage: boolean;
  onSaved: (s: OnboardingStatus) => void;
}) {
  const [value, setValue] = useState(name);
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);

  const save = () => {
    startTransition(async () => {
      const res = await updateWorkspaceNameAction(value);
      setMessage(res.ok ? 'Saved.' : (res.message ?? 'Save failed.'));
      if (res.ok) {
        const s = await onboardingStatusAction();
        if (s) onSaved(s);
      }
    });
  };

  return (
    <Card>
      <h2 className="text-sm font-semibold">Company details</h2>
      <p className="mt-1 text-xs text-muted">
        This name appears in your workspace and on customer-facing messages.
      </p>
      <label className="mt-3 block text-sm">
        Workspace name
        <input
          className={inputClass}
          value={value}
          onChange={e => setValue(e.target.value)}
          maxLength={200}
          disabled={!canManage}
        />
      </label>
      {canManage ? (
        <button type="button" className={`${primaryBtn} mt-3`} disabled={pending} onClick={save}>
          {pending ? 'Saving…' : 'Save'}
        </button>
      ) : null}
      {message ? <p role="status" className="mt-2 text-sm text-muted">{message}</p> : null}
    </Card>
  );
}

function DocsStep({
  kind,
  canManage,
  onChanged,
}: {
  kind: 'primary' | 'extra';
  canManage: boolean;
  onChanged: () => void;
}) {
  const [urls, setUrls] = useState('');
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const extra = kind === 'extra';

  const ingestUrls = () => {
    const list = urls.split('\n').map(u => u.trim()).filter(Boolean);
    if (list.length === 0) return;
    startTransition(async () => {
      const res = await ingestDocUrlsAction(list, kind);
      setMessage(res.ok ? `${res.message ?? 'Queued.'} Progress updates automatically.` : (res.message ?? 'Failed.'));
      if (res.ok) {
        setUrls('');
        onChanged();
      }
    });
  };

  const upload = (formData: FormData) => {
    startTransition(async () => {
      const res = await uploadDocFilesAction(formData);
      const results = Array.isArray(res.data)
        ? (res.data as { name: string; ok: boolean }[])
        : [];
      const failed = results.filter(r => !r.ok);
      setMessage(
        res.ok
          ? failed.length > 0
            ? `Uploaded ${results.length - failed.length}/${results.length} files.`
            : 'Files ingested.'
          : (res.message ?? 'Upload failed.'),
      );
      onChanged();
      if (fileRef.current) fileRef.current.value = '';
    });
  };

  return (
    <Card>
      <h2 className="text-sm font-semibold">
        {extra ? 'Extra documents (optional)' : 'Connect your docs'}
      </h2>
      <p className="mt-1 text-xs text-muted">
        {extra
          ? 'Anything else relevant — internal FAQs, policy notes. These are searchable and labelled “extra” on the Docs page.'
          : 'Upload help articles (.md, .txt, .html up to 1MB each) or paste public URLs — including your help center. The agent searches these before every answer.'}
      </p>
      {canManage ? (
        <div className="mt-4 space-y-4">
          <div>
            <label className="block text-xs font-medium">Upload files</label>
            <form
              action={formData => {
                formData.set('kind', kind);
                upload(formData);
              }}
              className="mt-1 flex items-center gap-2"
            >
              <input
                ref={fileRef}
                type="file"
                name="files"
                multiple
                accept=".md,.txt,.html"
                className="text-xs"
              />
              <button type="submit" disabled={pending} className={ghostBtn}>
                Upload
              </button>
            </form>
          </div>
          <div>
            <label className="block text-xs font-medium" htmlFor={`urls-${kind}`}>
              Or paste URLs, one per line (max 20)
            </label>
            <textarea
              id={`urls-${kind}`}
              className={`${inputClass} font-mono text-xs`}
              rows={4}
              value={urls}
              onChange={e => setUrls(e.target.value)}
              placeholder={'https://example.com/docs/getting-started\nhttps://example.com/help-center'}
            />
            <button
              type="button"
              className={`${primaryBtn} mt-2`}
              disabled={pending || urls.trim() === ''}
              onClick={ingestUrls}
            >
              {pending ? 'Working…' : 'Ingest URLs'}
            </button>
          </div>
        </div>
      ) : (
        <p className="mt-3 text-sm text-muted">Ask an admin or owner to manage documents.</p>
      )}
      {message ? <p role="status" className="mt-3 text-sm text-muted">{message}</p> : null}
    </Card>
  );
}

function PolicyStep({
  activeRulesJson,
  activeVersion,
}: {
  activeRulesJson: string;
  activeVersion: number | null;
}) {
  const [factsJson, setFactsJson] = useState(
    JSON.stringify(
      {
        planName: 'pro',
        amountPaidCents: 9900,
        daysSincePayment: 10,
        usageLevel: 'low',
        priorRefundCount: 0,
        subscriptionStatus: 'active',
        retentionOfferState: 'none',
      },
      null,
      2,
    ),
  );
  const [proposalJson, setProposalJson] = useState(
    JSON.stringify({ actionType: 'refund', amountCents: 4900, reason: 'test' }, null, 2),
  );
  const [result, setResult] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const runTest = () => {
    setResult(null);
    startTransition(async () => {
      const { testPolicyAction } = await import('../actions.ts');
      const res = await testPolicyAction(activeRulesJson, factsJson, proposalJson);
      setResult(res.ok ? JSON.stringify(res.data, null, 2) : (res.message ?? 'Test failed.'));
    });
  };

  let ruleCount = 0;
  try {
    ruleCount = (JSON.parse(activeRulesJson) as unknown[]).length;
  } catch {
    ruleCount = 0;
  }

  return (
    <Card>
      <h2 className="text-sm font-semibold">Your support policy</h2>
      <p className="mt-1 text-xs text-muted">
        {activeVersion !== null
          ? `Active policy v${activeVersion} with ${ruleCount} rules — started from the default template.`
          : 'No active policy yet.'}{' '}
        The agent can only take account actions that this policy allows, and hard limits
        (refund windows, amount caps) cannot be overridden.{' '}
        <a href="/policy" className="text-accent hover:underline">
          Edit rules on the Policy page
        </a>
        .
      </p>
      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <label className="block text-xs">
          Facts (JSON)
          <textarea
            value={factsJson}
            onChange={e => setFactsJson(e.target.value)}
            rows={8}
            className="mt-1 block w-full rounded border border-line bg-bg px-2 py-1 font-mono text-xs"
          />
        </label>
        <label className="block text-xs">
          Proposed action (JSON)
          <textarea
            value={proposalJson}
            onChange={e => setProposalJson(e.target.value)}
            rows={8}
            className="mt-1 block w-full rounded border border-line bg-bg px-2 py-1 font-mono text-xs"
          />
        </label>
        <div>
          <p className="text-xs font-medium">Decision</p>
          <button type="button" className={`${primaryBtn} mt-1`} disabled={pending} onClick={runTest}>
            {pending ? 'Testing…' : 'Test policy'}
          </button>
          {result ? (
            <pre className="mt-2 max-h-64 overflow-auto rounded border border-line bg-bg p-2 text-xs">
              {result}
            </pre>
          ) : null}
        </div>
      </div>
    </Card>
  );
}

function CustomersStep({
  canManage,
  count,
  onChanged,
}: {
  canManage: boolean;
  count: number;
  onChanged: () => void;
}) {
  const [csv, setCsv] = useState('');
  const [preview, setPreview] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const doPreview = () => {
    startTransition(async () => {
      const res = await previewCustomersCsvAction(csv);
      setPreview(res.ok ? JSON.stringify(res.data, null, 2).slice(0, 2000) : (res.message ?? 'Preview failed.'));
    });
  };

  const doApply = () => {
    startTransition(async () => {
      const res = await applyCustomersCsvAction(csv);
      setPreview(res.ok ? `Imported. ${res.message ?? ''}` : (res.message ?? 'Import failed.'));
      if (res.ok) {
        setCsv('');
        onChanged();
      }
    });
  };

  return (
    <Card>
      <h2 className="text-sm font-semibold">Customers (optional)</h2>
      <p className="mt-1 text-xs text-muted">
        {count > 0
          ? `${count} customer${count === 1 ? '' : 's'} imported so far.`
          : 'Import your customer list as CSV so the agent can look up real account facts. Skip this if you do not have one yet.'}
      </p>
      {canManage ? (
        <div className="mt-3 space-y-2">
          <textarea
            aria-label="Customers CSV"
            className={`${inputClass} font-mono text-xs`}
            rows={6}
            value={csv}
            onChange={e => setCsv(e.target.value)}
            placeholder={'customer_ref,email,display_name,plan_name,subscription_status\n cust_1,ada@example.com,Ada,pro,active'}
          />
          <div className="flex gap-2">
            <button type="button" className={ghostBtn} disabled={pending || !csv.trim()} onClick={doPreview}>
              Preview
            </button>
            <button type="button" className={primaryBtn} disabled={pending || !csv.trim()} onClick={doApply}>
              {pending ? 'Working…' : 'Import'}
            </button>
          </div>
          {preview ? (
            <pre className="max-h-48 overflow-auto rounded border border-line bg-bg p-2 text-xs">{preview}</pre>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}

interface ChatMessage {
  role: 'you' | 'agent';
  body: string;
  decision?: string;
}

function TestChatStep() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [pending, startTransition] = useTransition();
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, pending]);

  const send = () => {
    const text = input.trim();
    if (!text) return;
    setInput('');
    setMessages(m => [...m, { role: 'you', body: text }]);
    const formData = new FormData();
    formData.set('message', text);
    startTransition(async () => {
      const res = await testChatAction({ ok: false }, formData);
      setMessages(m => [
        ...m,
        {
          role: 'agent',
          body: res.ok && res.reply ? res.reply : (res.error ?? 'Test chat failed.'),
          decision: res.decision,
        },
      ]);
    });
  };

  return (
    <Card>
      <h2 className="text-sm font-semibold">Test chat</h2>
      <p className="mt-1 text-xs text-muted">
        Chat with the real agent on your docs and policy. It <strong>cannot create actions</strong> here —
        account actions are disabled in test mode.
      </p>
      <div className="mt-3 max-h-80 space-y-2 overflow-y-auto rounded border border-line bg-bg p-3">
        {messages.length === 0 ? (
          <p className="text-xs text-muted">Ask something a customer might ask, e.g. “how do I reset my password?”</p>
        ) : (
          messages.map((m, i) => (
            <div key={i} className={m.role === 'you' ? 'text-right' : 'text-left'}>
              <span
                className={`inline-block max-w-[85%] rounded-lg px-3 py-2 text-sm ${
                  m.role === 'you' ? 'bg-accent text-accent-fg' : 'bg-card'
                }`}
              >
                {m.body}
              </span>
              {m.decision ? (
                <span className="ml-2"><Badge>{m.decision}</Badge></span>
              ) : null}
            </div>
          ))
        )}
        {pending ? <p className="text-xs text-muted">Agent is thinking…</p> : null}
        <div ref={bottomRef} />
      </div>
      <div className="mt-2 flex gap-2">
        <input
          aria-label="Test message"
          className={inputClass}
          value={input}
          onChange={e => setInput(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter') send();
          }}
          placeholder="Type a customer question…"
          maxLength={4000}
        />
        <button type="button" className={primaryBtn} disabled={pending || input.trim() === ''} onClick={send}>
          Send
        </button>
      </div>
    </Card>
  );
}

function ChannelsStep({
  channel,
}: {
  channel: WizardProps['channel'];
}) {
  const snippet = channel.publicKey
    ? `<script src="${typeof window !== 'undefined' ? window.location.origin : ''}/widget.js" data-key="${channel.publicKey}"></script>`
    : null;
  const inboundAddress =
    channel.replyToDomain && channel.inboundEmailToken
      ? `support+${channel.inboundEmailToken}@${channel.replyToDomain}`
      : null;

  return (
    <Card>
      <h2 className="text-sm font-semibold">Channels</h2>
      <p className="mt-1 text-xs text-muted">
        Two ways customers reach the agent. Both stay quiet until you launch.
      </p>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <div>
          <h3 className="text-sm font-medium">Chat widget</h3>
          <p className="mt-1 text-xs text-muted">
            Paste this snippet before <code>&lt;/body&gt;</code> on your site.
          </p>
          {snippet ? (
            <pre className="mt-2 overflow-x-auto rounded border border-line bg-bg p-2 text-xs">{snippet}</pre>
          ) : (
            <p className="mt-2 text-xs text-muted">Widget key not configured.</p>
          )}
          {channel.allowedOrigins.length > 0 ? (
            <p className="mt-2 text-xs text-muted">
              Allowed origins: {channel.allowedOrigins.join(', ')}
            </p>
          ) : null}
        </div>
        <div>
          <h3 className="text-sm font-medium">Inbound email</h3>
          {inboundAddress ? (
            <>
              <p className="mt-1 text-xs text-muted">
                Forward or route support email to:
              </p>
              <code className="mt-1 block rounded border border-line bg-bg p-2 text-xs">{inboundAddress}</code>
            </>
          ) : (
            <p className="mt-1 text-xs text-muted">
              Email channel is not configured yet — set a reply-to domain on the{' '}
              <a href="/channels" className="text-accent hover:underline">Channels page</a>.
            </p>
          )}
        </div>
      </div>
      <p className="mt-4 text-xs text-muted">
        <a href="/channels" className="text-accent hover:underline">
          Manage channel settings
        </a>
      </p>
    </Card>
  );
}

function LaunchStep({
  status,
  requirementsMet,
  isOwner,
  onChanged,
}: {
  status: OnboardingStatus;
  requirementsMet: boolean;
  isOwner: boolean;
  onChanged: (s: OnboardingStatus) => void;
}) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const live = status.launchStatus === 'live';

  const act = (fn: () => Promise<{ ok: boolean; message?: string }>) => {
    startTransition(async () => {
      const res = await fn();
      setMessage(res.message ?? (res.ok ? 'Done.' : 'Failed.'));
      const s = await onboardingStatusAction();
      if (s) onChanged(s);
    });
  };

  return (
    <Card>
      <h2 className="text-sm font-semibold">Launch</h2>
      <ul className="mt-3 space-y-1 text-sm">
        <li className={status.documentCount > 0 ? 'text-success' : 'text-muted'}>
          {status.documentCount > 0 ? '✓' : '○'} At least one ingested document ({status.documentCount})
        </li>
        <li className={status.hasActivePolicy ? 'text-success' : 'text-muted'}>
          {status.hasActivePolicy ? '✓' : '○'} An active policy
        </li>
      </ul>
      <p className="mt-3 text-xs text-muted">
        {live
          ? 'Your workspace is live — the widget and email channel run the agent for real customers.'
          : requirementsMet
            ? 'Ready to launch. While live, customer-facing replies send automatically and account actions still follow your approval settings.'
            : 'Finish the earlier steps to launch. In draft, only the test chat works.'}
      </p>
      {isOwner ? (
        <div className="mt-4 flex gap-2">
          {live ? (
            <button
              type="button"
              className={ghostBtn}
              disabled={pending}
              onClick={() => act(pauseTenantAction)}
            >
              {pending ? 'Working…' : 'Pause (back to draft)'}
            </button>
          ) : (
            <button
              type="button"
              className={primaryBtn}
              disabled={pending || !requirementsMet}
              onClick={() => act(launchTenantAction)}
            >
              {pending ? 'Working…' : 'Launch'}
            </button>
          )}
        </div>
      ) : (
        <p className="mt-3 text-xs text-muted">Only the workspace owner can launch or pause.</p>
      )}
      {message ? <p role="status" className="mt-3 text-sm text-muted">{message}</p> : null}
    </Card>
  );
}
