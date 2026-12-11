import { LoginForm } from './login-form.tsx';

export default function LoginPage() {
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-sm rounded-lg border border-line bg-card p-8">
        <h1 className="text-xl font-semibold">Support Agent</h1>
        <p className="mt-1 text-sm text-muted">Sign in to your workspace.</p>
        <LoginForm />
      </div>
    </main>
  );
}
