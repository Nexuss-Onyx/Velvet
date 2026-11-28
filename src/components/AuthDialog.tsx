import { useEffect, useState } from 'react';
import { AlertCircle, Check, Copy, ExternalLink, LogIn, X } from 'lucide-react';

interface AuthDialogProps {
  isOpen: boolean;
  oauthConfigured: boolean;
  redirectUri: string;
  errorMessage: string | null;
  authUrl: string | null;
  isBusy: boolean;
  onRetrySignIn: () => void;
  onClose: () => void;
}

export function AuthDialog({
  isOpen,
  oauthConfigured,
  redirectUri,
  errorMessage,
  authUrl,
  isBusy,
  onRetrySignIn,
  onClose,
}: AuthDialogProps) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleCopyUri = async () => {
    if (!redirectUri) return;
    try {
      await navigator.clipboard.writeText(redirectUri);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-dialog-title"
        data-testid="auth-dialog"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl border border-zinc-200 bg-white p-5 shadow-lg"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2
              id="auth-dialog-title"
              className="text-[15px] font-semibold tracking-tight text-zinc-950"
            >
              Sign in to Digital-Lib
            </h2>
            <p className="mt-1 text-[13px] leading-relaxed text-zinc-500">
              {oauthConfigured
                ? 'Continue with your Google account to sync study chats across sessions.'
                : 'Google sign-in is waiting for OAuth client credentials on this server.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sign in dialog"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-zinc-900"
          >
            <X className="h-4 w-4 stroke-[1.75]" aria-hidden="true" />
          </button>
        </div>

        {errorMessage && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2 rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-[12.5px] text-zinc-700"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 stroke-[1.75] text-zinc-500" aria-hidden="true" />
            <span>{errorMessage}</span>
          </div>
        )}

        {!oauthConfigured ? (
          <div className="mt-4 space-y-3 rounded-xl border border-zinc-200/90 bg-zinc-50/70 p-3.5">
            <div className="text-[12px] font-medium text-zinc-700">
              Authorized redirect URI for this origin
            </div>
            <div className="flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-2.5 py-2">
              <code className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-zinc-800">
                {redirectUri}
              </code>
              <button
                type="button"
                onClick={handleCopyUri}
                aria-label="Copy redirect URI"
                title="Copy redirect URI"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-zinc-900"
              >
                {copied ? (
                  <Check className="h-3.5 w-3.5 stroke-[1.75] text-zinc-900" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5 stroke-[1.75]" aria-hidden="true" />
                )}
              </button>
            </div>
            <p className="text-[12px] leading-relaxed text-zinc-500">
              Add <code className="font-mono text-zinc-700">GOOGLE_CLIENT_ID</code> and{' '}
              <code className="font-mono text-zinc-700">GOOGLE_CLIENT_SECRET</code> in your
              environment secrets, then retry below.
            </p>
          </div>
        ) : null}

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-9 rounded-lg px-3.5 text-[13px] font-medium text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-950 focus-visible:outline-2 focus-visible:outline-zinc-900"
          >
            Close
          </button>

          {oauthConfigured && authUrl ? (
            <button
              type="button"
              onClick={onRetrySignIn}
              disabled={isBusy}
              className="inline-flex h-9 items-center gap-2 rounded-lg bg-zinc-900 px-4 text-[13px] font-medium text-white transition-colors hover:bg-zinc-800 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-zinc-900"
            >
              <ExternalLink className="h-3.5 w-3.5 stroke-[1.75]" aria-hidden="true" />
              <span>Continue with Google</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onRetrySignIn}
              disabled={isBusy}
              className="inline-flex h-9 items-center gap-2 rounded-lg bg-zinc-900 px-4 text-[13px] font-medium text-white transition-colors hover:bg-zinc-800 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-zinc-900"
            >
              <LogIn className="h-3.5 w-3.5 stroke-[1.75]" aria-hidden="true" />
              <span>{oauthConfigured ? 'Continue with Google' : 'Check configuration'}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
