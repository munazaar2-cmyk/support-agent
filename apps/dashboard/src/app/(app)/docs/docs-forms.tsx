'use client';

import { useState, useTransition } from 'react';
import { Card } from '../../../components/ui.tsx';
import { ingestDocUrlsAction, testDocSearchAction, uploadDocFilesAction } from '../actions.ts';

export function DocsForms() {
  return (
    <>
      <IngestUrlsCard />
      <UploadCard />
      <SearchCard />
    </>
  );
}

function IngestUrlsCard() {
  const [pending, startTransition] = useTransition();
  const [urls, setUrls] = useState('');
  const [message, setMessage] = useState<string | null>(null);

  const submit = () => {
    setMessage(null);
    const list = urls.split('\n').map(u => u.trim()).filter(Boolean);
    startTransition(async () => {
      const result = await ingestDocUrlsAction(list);
      setMessage(result.ok ? (result.message ?? 'Queued.') : (result.message ?? 'Failed.'));
      if (result.ok) setUrls('');
    });
  };

  return (
    <Card>
      <h2 className="mb-1 text-sm font-semibold">Add from URLs</h2>
      <p className="mb-2 text-xs text-muted">
        Up to 20 public URLs, one per line. Ingestion runs in the background.
      </p>
      <textarea
        aria-label="URLs"
        value={urls}
        onChange={e => setUrls(e.target.value)}
        rows={4}
        placeholder={'https://example.com/docs/getting-started\nhttps://example.com/pricing'}
        className="block w-full rounded border border-line bg-bg px-2 py-1 font-mono text-xs"
      />
      <button
        type="button"
        disabled={pending || urls.trim() === ''}
        onClick={submit}
        className="mt-2 rounded bg-accent px-3 py-1.5 text-sm text-accent-fg disabled:opacity-50"
      >
        Queue ingestion
      </button>
      {message ? (
        <p role="status" className="mt-2 text-xs text-muted">{message}</p>
      ) : null}
    </Card>
  );
}

function UploadCard() {
  const [pending, startTransition] = useTransition();
  const [results, setResults] = useState<{ name: string; ok: boolean; error?: string }[] | null>(null);

  const submit = (formData: FormData) => {
    setResults(null);
    startTransition(async () => {
      const result = await uploadDocFilesAction(formData);
      if (result.ok && Array.isArray(result.data)) {
        setResults(result.data as { name: string; ok: boolean; error?: string }[]);
      } else {
        setResults([{ name: 'upload', ok: false, error: result.message ?? 'Failed' }]);
      }
    });
  };

  return (
    <Card>
      <h2 className="mb-1 text-sm font-semibold">Upload files</h2>
      <p className="mb-2 text-xs text-muted">
        .md, .txt or .html, max 1 MB each, up to 50 files.
      </p>
      <form action={submit}>
        <input
          type="file"
          name="files"
          multiple
          accept=".md,.txt,.html"
          className="block w-full text-xs"
        />
        <button
          type="submit"
          disabled={pending}
          className="mt-2 rounded bg-accent px-3 py-1.5 text-sm text-accent-fg disabled:opacity-50"
        >
          Upload
        </button>
      </form>
      {results ? (
        <ul className="mt-2 space-y-1 text-xs">
          {results.map((r, i) => (
            <li key={i} className={r.ok ? 'text-success' : 'text-danger'}>
              {r.ok ? '✓' : '✗'} {r.name}
              {r.error ? ` — ${r.error}` : ''}
            </li>
          ))}
        </ul>
      ) : null}
    </Card>
  );
}

function SearchCard() {
  const [pending, startTransition] = useTransition();
  const [query, setQuery] = useState('');
  const [output, setOutput] = useState<string | null>(null);

  const run = () => {
    setOutput(null);
    startTransition(async () => {
      const result = await testDocSearchAction(query);
      setOutput(result.ok ? JSON.stringify(result.data, null, 2) : (result.message ?? 'Failed.'));
    });
  };

  return (
    <Card>
      <h2 className="mb-1 text-sm font-semibold">Test search</h2>
      <p className="mb-2 text-xs text-muted">Runs the same search the agent uses.</p>
      <div className="flex gap-2">
        <input
          aria-label="Search query"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="how do refunds work?"
          className="min-w-0 flex-1 rounded border border-line bg-bg px-2 py-1 text-sm"
        />
        <button
          type="button"
          disabled={pending || query.trim() === ''}
          onClick={run}
          className="rounded bg-accent px-3 py-1.5 text-sm text-accent-fg disabled:opacity-50"
        >
          Search
        </button>
      </div>
      {output ? (
        <pre className="mt-2 max-h-72 overflow-auto rounded bg-bg p-2 text-xs">{output}</pre>
      ) : null}
    </Card>
  );
}
