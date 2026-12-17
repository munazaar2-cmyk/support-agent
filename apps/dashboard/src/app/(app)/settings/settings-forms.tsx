'use client';

import { useState, useTransition } from 'react';
import type { MemberRecord, TenantProfile } from '@support-agent/db';
import { Badge, Card } from '../../../components/ui.tsx';
import {
  removeMemberAction,
  updateCompanyProfileAction,
  updateMemberRoleAction,
  updateSpendCapAction,
} from '../actions.ts';
import { pauseTenantAction } from '../onboarding/actions.ts';

function useAction() {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const run = (fn: () => Promise<{ ok: boolean; message?: string }>) => {
    setMessage(null);
    startTransition(async () => {
      const result = await fn();
      setMessage(result.ok ? (result.message ?? 'Saved.') : (result.message ?? 'Something went wrong.'));
    });
  };
  return { pending, message, run, setMessage };
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium">{label}</span>
      {children}
    </label>
  );
}

const inputCls =
  'w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-accent';

export function SettingsForms({
  profile,
  members,
  dailyCapUsd,
  launchStatus,
  currentUserId,
  canManage,
  isOwner,
}: {
  profile: TenantProfile;
  members: MemberRecord[];
  dailyCapUsd: number | null;
  launchStatus: 'draft' | 'live';
  currentUserId: string;
  canManage: boolean;
  isOwner: boolean;
}) {
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="min-w-0 space-y-6">
        <CompanyCard profile={profile} canManage={canManage} />
        <SpendCapCard dailyCapUsd={dailyCapUsd} canManage={canManage} />
        <RetentionCard />
      </div>
      <div className="min-w-0 space-y-6">
        <MembersCard members={members} currentUserId={currentUserId} canManage={canManage} isOwner={isOwner} />
        <DangerCard launchStatus={launchStatus} isOwner={isOwner} companyName={profile.name} />
        <BillingCard />
      </div>
    </div>
  );
}

function CompanyCard({ profile, canManage }: { profile: TenantProfile; canManage: boolean }) {
  const [name, setName] = useState(profile.name);
  const [website, setWebsite] = useState(profile.website);
  const { pending, message, run } = useAction();
  return (
    <Card>
      <h2 className="mb-3 text-base font-semibold">Company</h2>
      <form
        className="space-y-3"
        onSubmit={e => {
          e.preventDefault();
          run(() => updateCompanyProfileAction({ name, website }));
        }}
      >
        <Field label="Company name">
          <input className={inputCls} value={name} onChange={e => setName(e.target.value)} disabled={!canManage} required maxLength={200} />
        </Field>
        <Field label="Website">
          <input className={inputCls} value={website} onChange={e => setWebsite(e.target.value)} disabled={!canManage} maxLength={500} placeholder="https://example.com" />
        </Field>
        {message ? <p className="text-sm text-muted" role="status">{message}</p> : null}
        {canManage ? (
          <button type="submit" disabled={pending} className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-accent-fg disabled:opacity-50">
            {pending ? 'Saving…' : 'Save changes'}
          </button>
        ) : null}
      </form>
    </Card>
  );
}

function SpendCapCard({ dailyCapUsd, canManage }: { dailyCapUsd: number | null; canManage: boolean }) {
  const [cap, setCap] = useState(dailyCapUsd === null ? '' : String(dailyCapUsd));
  const { pending, message, run } = useAction();
  return (
    <Card>
      <h2 className="mb-1 text-base font-semibold">Daily model-spend cap</h2>
      <p className="mb-3 text-sm text-muted">
        The agent pauses new runs for the day once model spend reaches this amount. Leave empty for no cap.
      </p>
      <form
        className="flex items-end gap-3"
        onSubmit={e => {
          e.preventDefault();
          const trimmed = cap.trim();
          const value = trimmed === '' ? null : Number(trimmed);
          if (value !== null && (!Number.isFinite(value) || value <= 0)) {
            return;
          }
          run(() => updateSpendCapAction(value));
        }}
      >
        <div className="w-40">
          <Field label="USD per day">
            <input className={inputCls} value={cap} onChange={e => setCap(e.target.value)} disabled={!canManage} inputMode="decimal" placeholder="e.g. 5.00" />
          </Field>
        </div>
        {canManage ? (
          <button type="submit" disabled={pending} className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-accent-fg disabled:opacity-50">
            {pending ? 'Saving…' : 'Save'}
          </button>
        ) : null}
      </form>
      {message ? <p className="mt-2 text-sm text-muted" role="status">{message}</p> : null}
    </Card>
  );
}

function RetentionCard() {
  return (
    <Card>
      <h2 className="mb-1 text-base font-semibold">Data retention</h2>
      <p className="text-sm text-muted">
        Conversations, tickets and the audit log are kept for the lifetime of the workspace so you can always
        review what the agent did. Automatic retention windows are coming soon.
      </p>
    </Card>
  );
}

function MembersCard({
  members,
  currentUserId,
  canManage,
  isOwner,
}: {
  members: MemberRecord[];
  currentUserId: string;
  canManage: boolean;
  isOwner: boolean;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const changeRole = async (userId: string, role: string) => {
    setBusyId(userId);
    setError(null);
    const result = await updateMemberRoleAction(userId, role);
    if (!result.ok) setError(result.message ?? 'Could not update role.');
    setBusyId(null);
  };
  const remove = async (userId: string) => {
    setBusyId(userId);
    setError(null);
    const result = await removeMemberAction(userId);
    if (!result.ok) setError(result.message ?? 'Could not remove member.');
    setBusyId(null);
  };

  return (
    <Card>
      <h2 className="mb-1 text-base font-semibold">Team members</h2>
      <p className="mb-3 text-sm text-muted">
        Owners can change everything; admins manage day-to-day settings; viewers can look but not change.
        New teammates join through an invite link issued when their access is approved.
      </p>
      {error ? <p className="mb-2 text-sm text-red-600" role="alert">{error}</p> : null}
      <ul className="divide-y divide-line">
        {members.map(m => (
          <li key={m.userId} className="flex flex-wrap items-center gap-3 py-2.5">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{m.email}</p>
              <p className="text-xs text-muted">{m.userId === currentUserId ? 'you' : ''}</p>
            </div>
            {canManage && !(isOwner === false && m.role === 'owner') ? (
              <>
                <select
                  aria-label={`Role for ${m.email}`}
                  className="rounded-lg border border-line bg-bg px-2 py-1 text-sm"
                  value={m.role}
                  disabled={busyId === m.userId}
                  onChange={e => void changeRole(m.userId, e.target.value)}
                >
                  <option value="owner">owner</option>
                  <option value="admin">admin</option>
                  <option value="viewer">viewer</option>
                </select>
                {m.userId !== currentUserId ? (
                  <button
                    type="button"
                    className="text-sm text-red-600 underline disabled:opacity-50"
                    disabled={busyId === m.userId}
                    onClick={() => void remove(m.userId)}
                  >
                    Remove
                  </button>
                ) : null}
              </>
            ) : (
              <Badge>{m.role}</Badge>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function DangerCard({
  launchStatus,
  isOwner,
  companyName,
}: {
  launchStatus: 'draft' | 'live';
  isOwner: boolean;
  companyName: string;
}) {
  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState('');
  const { pending, message, run, setMessage } = useAction();
  const live = launchStatus === 'live';
  return (
    <Card className="border-red-300">
      <h2 className="mb-1 text-base font-semibold text-red-700">Danger zone</h2>
      <p className="mb-3 text-sm text-muted">
        {live
          ? 'Pausing returns the agent to draft mode: the widget and email channels stop answering customers until you launch again.'
          : 'The agent is already in draft mode.'}
      </p>
      {isOwner ? (
        <div className="space-y-3">
          {live ? (
            <button
              type="button"
              disabled={pending}
              className="rounded-lg border border-red-600 px-4 py-2 text-sm font-medium text-red-700 disabled:opacity-50"
              onClick={() => run(async () => {
                const result = await pauseTenantAction();
                return { ok: result.ok, message: result.ok ? 'Agent paused.' : result.message };
              })}
            >
              {pending ? 'Working…' : 'Pause the agent'}
            </button>
          ) : null}
          {!confirming ? (
            <button
              type="button"
              className="block text-sm text-red-700 underline"
              onClick={() => setConfirming(true)}
            >
              Delete this workspace
            </button>
          ) : (
            <div className="rounded-lg border border-red-300 p-3">
              <p className="mb-2 text-sm">
                This permanently deletes <strong>{companyName}</strong>, all tickets, docs and settings. This cannot be undone.
              </p>
              <p className="mb-2 text-sm text-muted">
                Type <code className="rounded bg-bg px-1">{companyName}</code> to confirm.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  className={inputCls + ' max-w-xs'}
                  value={typed}
                  onChange={e => setTyped(e.target.value)}
                  placeholder={companyName}
                  aria-label="Type company name to confirm deletion"
                />
                <button
                  type="button"
                  disabled={typed !== companyName}
                  className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-40"
                  onClick={() => {
                    // Workspace deletion is not yet self-serve; contact support.
                    setMessage('Workspace deletion is handled by support — contact us to request it.');
                  }}
                >
                  Request deletion
                </button>
                <button type="button" className="text-sm underline" onClick={() => { setConfirming(false); setTyped(''); }}>
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <p className="text-sm text-muted">Only the workspace owner can change these settings.</p>
      )}
      {message ? <p className="mt-2 text-sm text-muted" role="status">{message}</p> : null}
    </Card>
  );
}

function BillingCard() {
  return (
    <Card>
      <h2 className="mb-1 text-base font-semibold">Billing</h2>
      <Badge tone="gray">Coming soon</Badge>
      <p className="mt-2 text-sm text-muted">
        Plans and billing are not available yet. Your workspace keeps running in the meantime.
      </p>
    </Card>
  );
}
