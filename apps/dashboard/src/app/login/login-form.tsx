'use client';

import { useActionState, useState } from 'react';
import { createClient } from '../../lib/supabase/client.ts';
import { signUpWithPassword, type SignUpState } from './actions.ts';

const initialSignUpState: SignUpState = { ok: false, error: null };

export function LoginForm() {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [signUpState, signUpFormAction, signUpPending] = useActionState(
    signUpWithPassword,
    initialSignUpState,
  );

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const supabase = createClient();
      const { error: signInError } = await supabase.auth.signInWithPassword({
        email,
        password,
      });
      if (signInError) {
        setError(signInError.message);
        return;
      }
      window.location.href = '/';
    } catch {
      setError('Sign-in failed. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  if (mode === 'signup') {
    return (
      <form action={signUpFormAction} className="mt-6 space-y-4">
        <div>
          <label htmlFor="email" className="block text-sm font-medium">
            Email
          </label>
          <input
            id="email"
            name="email"
            type="email"
            required
            autoComplete="email"
            className="mt-1 w-full rounded border border-line bg-bg px-3 py-2 text-sm"
          />
        </div>
        <div>
          <label htmlFor="password" className="block text-sm font-medium">
            Password
          </label>
          <input
            id="password"
            name="password"
            type="password"
            required
            minLength={8}
            autoComplete="new-password"
            className="mt-1 w-full rounded border border-line bg-bg px-3 py-2 text-sm"
          />
        </div>
        {signUpState.error ? (
          <p role="alert" className="text-sm text-danger">
            {signUpState.error}
          </p>
        ) : null}
        {signUpState.ok ? (
          <p className="text-sm text-muted">
            Account created.{' '}
            <button
              type="button"
              className="font-medium text-accent underline"
              onClick={() => {
                setMode('signin');
              }}
            >
              Sign in
            </button>{' '}
            with your email and password.
          </p>
        ) : null}
        <button
          type="submit"
          disabled={signUpPending}
          className="w-full rounded bg-accent px-3 py-2 text-sm font-medium text-accent-fg disabled:opacity-50"
        >
          {signUpPending ? 'Creating account…' : 'Create account'}
        </button>
        <p className="text-center text-sm text-muted">
          Already have an account?{' '}
          <button
            type="button"
            className="font-medium text-accent underline"
            onClick={() => setMode('signin')}
          >
            Sign in
          </button>
        </p>
      </form>
    );
  }

  return (
    <form onSubmit={onSubmit} className="mt-6 space-y-4">
      <div>
        <label htmlFor="email" className="block text-sm font-medium">
          Email
        </label>
        <input
          id="email"
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={e => setEmail(e.target.value)}
          className="mt-1 w-full rounded border border-line bg-bg px-3 py-2 text-sm"
        />
      </div>
      <div>
        <label htmlFor="password" className="block text-sm font-medium">
          Password
        </label>
        <input
          id="password"
          type="password"
          required
          autoComplete="current-password"
          value={password}
          onChange={e => setPassword(e.target.value)}
          className="mt-1 w-full rounded border border-line bg-bg px-3 py-2 text-sm"
        />
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <button
        type="submit"
        disabled={busy}
        className="w-full rounded bg-accent px-3 py-2 text-sm font-medium text-accent-fg disabled:opacity-50"
      >
        {busy ? 'Signing in…' : 'Sign in'}
      </button>
      <p className="text-center text-sm text-muted">
        No account?{' '}
        <button
          type="button"
          className="font-medium text-accent underline"
          onClick={() => setMode('signup')}
        >
          Create one
        </button>
      </p>
    </form>
  );
}
