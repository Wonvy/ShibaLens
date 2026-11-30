import { KeyRound } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { submitAccessCode } from '../sync';
import { useT } from '../store';
import { Logo } from './icons';
import { cls } from './ui';

const LENGTH = 6;

/** 访客打开共享链接后先输入 6 位访问密码，通过后才看得到画面 */
export function AccessGate() {
  const t = useT();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ kind: 'wrong'; remaining?: number } | { kind: 'locked'; until: number } | null>(null);
  const [now, setNow] = useState(Date.now());
  const [shake, setShake] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => input.current?.focus(), []);

  // 锁定倒计时
  const lockedFor = error?.kind === 'locked' ? Math.max(0, Math.ceil((error.until - now) / 1000)) : 0;
  useEffect(() => {
    if (error?.kind !== 'locked') return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [error]);
  useEffect(() => {
    if (error?.kind === 'locked' && lockedFor === 0) {
      setError(null);
      input.current?.focus();
    }
  }, [error, lockedFor]);

  const submit = async (value: string) => {
    if (busy || value.length !== LENGTH || lockedFor > 0) return;
    setBusy(true);
    try {
      const result = await submitAccessCode(value);
      if (result.ok) return;
      setCode('');
      setShake((n) => n + 1);
      setError(result.error === 'locked' ? { kind: 'locked', until: Date.now() + result.retryAfter * 1000 } : { kind: 'wrong', remaining: result.remaining });
      setNow(Date.now());
    } catch {
      setError({ kind: 'wrong' });
    } finally {
      setBusy(false);
      input.current?.focus();
    }
  };

  const onChange = (raw: string) => {
    const value = raw.replace(/\D/g, '').slice(0, LENGTH);
    setCode(value);
    if (error?.kind === 'wrong') setError(null);
    if (value.length === LENGTH) void submit(value);
  };

  return (
    <div className="access-gate" role="dialog" aria-modal="true" aria-label={t('access.title')}>
      <div className="panel access-card">
        <div className="access-brand">
          <Logo size={34} />
          <b>ShibaLens</b>
        </div>
        <div className="access-icon">
          <KeyRound size={22} />
        </div>
        <h1>{t('access.title')}</h1>
        <p className="hint">{t('access.hint')}</p>
        <label key={shake} className={cls('code-boxes', shake > 0 && 'shake', busy && 'busy')} onClick={() => input.current?.focus()}>
          {Array.from({ length: LENGTH }, (_, i) => (
            <span key={i} className={cls('code-box', i === Math.min(code.length, LENGTH - 1) && !busy && lockedFor === 0 && 'focus', i < code.length && 'filled')}>
              {code[i] ?? ''}
            </span>
          ))}
          <input
            ref={input}
            value={code}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void submit(code)}
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]*"
            maxLength={LENGTH}
            disabled={lockedFor > 0}
            aria-label={t('access.title')}
          />
        </label>
        <p className={cls('access-status', error && 'error')}>
          {busy
            ? t('access.checking')
            : error?.kind === 'locked'
              ? t('access.locked', { seconds: lockedFor })
              : error?.kind === 'wrong'
                ? error.remaining !== undefined
                  ? t('access.wrongRemaining', { count: error.remaining })
                  : t('access.wrong')
                : ' '}
        </p>
      </div>
    </div>
  );
}
