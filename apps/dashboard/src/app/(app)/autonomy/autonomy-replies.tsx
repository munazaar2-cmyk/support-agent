'use client';

import { useState, useTransition } from 'react';
import type { ChannelDashboardView } from '@support-agent/db';
import { updateChannelSettingsAction } from '../actions.ts';
import { Card } from '../../../components/ui.tsx';

export function AutonomyReplies({
  channel,
  canEdit,
}: {
  channel: ChannelDashboardView;
  canEdit: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const [autoSend, setAutoSend] = useState(channel.autoSendAnswers);
  const [threshold, setThreshold] = useState(channel.autoSendMinConfidence);

  const save = (update: Parameters<typeof updateChannelSettingsAction>[0]) => {
    setMessage(null);
    startTransition(async () => {
      const result = await updateChannelSettingsAction(update);
      setMessage(result.ok ? 'Saved.' : (result.message ?? 'Failed.'));
    });
  };

  return (
    <Card>
      <h2 className="mb-1 text-sm font-semibold">Replies</h2>
      <p className="mb-3 text-sm text-muted">
        What the agent may send to customers without asking first.
      </p>
      <div className="space-y-4">
        <label className="flex items-start gap-3 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={autoSend}
            disabled={!canEdit || pending}
            onChange={e => {
              setAutoSend(e.target.checked);
              save({ autoSendAnswers: e.target.checked });
            }}
          />
          <span>
            <span className="font-medium">Send answers automatically</span>
            <span className="block text-xs text-muted">
              On by default. The agent still only sends validated, cited answers; anything uncertain is
              held for approval instead.
            </span>
          </span>
        </label>

        <div>
          <label htmlFor="confidence-threshold" className="text-sm font-medium">
            Confidence threshold: {Math.round(threshold * 100)}%
          </label>
          <input
            id="confidence-threshold"
            type="range"
            min={50}
            max={100}
            step={5}
            value={Math.round(threshold * 100)}
            disabled={!canEdit || pending}
            onChange={e => setThreshold(Number(e.target.value) / 100)}
            onMouseUp={() => save({ autoSendMinConfidence: threshold })}
            onTouchEnd={() => save({ autoSendMinConfidence: threshold })}
            onKeyUp={() => save({ autoSendMinConfidence: threshold })}
            className="mt-1 w-full"
          />
          <p className="text-xs text-muted">
            Below this confidence the agent asks a clarifying question or holds the reply for review
            instead of sending it.
          </p>
        </div>

        <div>
          <div className="text-sm font-medium">Always escalates to a human</div>
          <ul className="mt-1 list-disc pl-5 text-sm text-muted">
            <li>Legal threats, chargebacks or refund demands that exceed policy</li>
            <li>Anything that looks like someone trying to trick the agent</li>
            <li>Account actions set to “ask for approval” or “suggest only”</li>
            <li>Questions the docs cannot answer with a citation</li>
          </ul>
        </div>

        {message ? (
          <p role="status" className="text-sm text-muted">
            {message}
          </p>
        ) : null}
      </div>
    </Card>
  );
}
