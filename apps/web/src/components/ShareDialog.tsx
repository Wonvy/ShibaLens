import { Copy, Globe, KeyRound, Link2, Power, Radio, RefreshCw, Wifi, X } from 'lucide-react';
import QRCode from 'qrcode';
import { useEffect, useRef, useState } from 'react';
import { copyText, fetchShareInfo, setShareAccess, setShareRunning, setTunnel, shareCurrentModel, type ShareInfo } from '../actions';
import { setState, toast, useStore, useT } from '../store';
import { setSyncEnabled, setSyncFollow } from '../sync';
import { cls, IconButton, Toggle } from './ui';

export function QrImage({ text, size = 196 }: { text: string; size?: number }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    let alive = true;
    QRCode.toDataURL(text, { margin: 1, width: size * 2, errorCorrectionLevel: 'M' }).then((url) => alive && setSrc(url), () => setSrc(''));
    return () => {
      alive = false;
    };
  }, [text, size]);
  return (
    <div className="qr" style={{ width: size, height: size }}>
      {src && <img src={src} alt="QR code" width={size - 16} height={size - 16} />}
    </div>
  );
}

function LinkRow({ url }: { url: string }) {
  const t = useT();
  return (
    <div className="link-row">
      <code title={url}>{url}</code>
      <IconButton
        label={t('share.copy')}
        tipSide="none"
        className="sm"
        onClick={async () => {
          if (await copyText(url)) toast('success', 'share.copied');
        }}
      >
        <Copy size={14} />
      </IconButton>
    </div>
  );
}

/** 外网隧道正在安装或启动：对话框每秒刷新一次状态 */
const busyTunnel = (info: ShareInfo | null | undefined) => info?.tunnel.state === 'starting' || info?.tunnel.state === 'installing';

/** 局域网 / 外网访问 */
export function ShareDialog() {
  const t = useT();
  const open = useStore((s) => s.shareOpen);
  const model = useStore((s) => s.model);
  const [info, setInfo] = useState<ShareInfo | null | undefined>(undefined);
  const [lanIndex, setLanIndex] = useState(0);
  const [includeModel, setIncludeModel] = useState(true);
  const [modelPath, setModelPath] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sync = useStore((s) => s.sync);
  const syncFollow = useStore((s) => s.syncFollow);
  const timer = useRef<number>(0);

  const close = () => setState({ shareOpen: false });

  // 打开时取一次状态；隧道启动中每秒刷新
  useEffect(() => {
    if (!open) return;
    let alive = true;
    const poll = async () => {
      const next = await fetchShareInfo();
      if (!alive) return;
      setInfo(next);
      if (busyTunnel(next)) timer.current = window.setTimeout(poll, 1000);
    };
    void poll();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => {
      alive = false;
      clearTimeout(timer.current);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // 需要带上模型时，先把当前模型交给本机服务
  useEffect(() => {
    if (!open || !includeModel || !model) {
      setModelPath(null);
      return;
    }
    let alive = true;
    shareCurrentModel().then(
      (p) => alive && setModelPath(p),
      () => {
        if (alive) setModelPath(null);
        toast('warn', 'share.modelFailed');
      },
    );
    return () => {
      alive = false;
    };
  }, [open, includeModel, model]);

  if (!open) return null;

  const withModel = (base: string) => (modelPath ? `${base.replace(/\/$/, '')}/?model=${encodeURIComponent(modelPath)}` : base);
  const toggleTunnel = async (on: boolean) => {
    await setTunnel(on);
    const next = await fetchShareInfo();
    setInfo(next);
    if (busyTunnel(next)) {
      clearTimeout(timer.current);
      const poll = async () => {
        const n = await fetchShareInfo();
        setInfo(n);
        if (busyTunnel(n)) timer.current = window.setTimeout(poll, 1000);
      };
      timer.current = window.setTimeout(poll, 1000);
    }
  };

  /** 桌面版：开启 / 停止内置的共享服务 */
  const toggleRunning = async (on: boolean) => {
    setBusy(true);
    try {
      await setShareRunning(on);
    } catch (err) {
      toast('error', 'share.startFailed', { detail: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
      setInfo(await fetchShareInfo());
    }
  };

  const toggleSync = async (on: boolean) => {
    setBusy(true);
    await setSyncEnabled(on);
    setBusy(false);
    setInfo(await fetchShareInfo());
  };

  const changeAccess = async (patch: { required?: boolean; regenerate?: boolean }) => {
    setBusy(true);
    try {
      await setShareAccess(patch);
    } finally {
      setBusy(false);
      setInfo(await fetchShareInfo());
    }
  };

  const desktop = info?.mode === 'desktop';
  const access = info?.access;
  const lan = info?.lan ?? [];
  const lanUrl = lan[Math.min(lanIndex, lan.length - 1)];
  const tunnel = info?.tunnel;
  const installCmd = navigator.userAgent.includes('Windows') ? 'winget install Cloudflare.cloudflared' : 'brew install cloudflared';

  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="panel dialog share-dialog" role="dialog" aria-modal="true" aria-label={t('share.title')}>
        <div className="dialog-head">
          <b>{t('share.title')}</b>
          <div className="spacer" />
          <IconButton label={t('common.close')} onClick={close} tipSide="none">
            <X size={18} />
          </IconButton>
        </div>
        <div className="dialog-body">
          {info === null && (
            <section>
              <p className="hint">{t('share.unavailable')}</p>
              <h3>{t('share.thisAddress')}</h3>
              <LinkRow url={location.href} />
            </section>
          )}

          {info && !info.running && (
            <section className="share-intro">
              <div className="share-intro-icon">
                <Radio size={22} />
              </div>
              <p className="hint">{t('share.desktopIntro')}</p>
              <button type="button" className="btn primary" disabled={busy} onClick={() => void toggleRunning(true)}>
                <Wifi size={15} />
                {t('share.startSharing')}
              </button>
              <p className="hint">{t('share.endsOnClose')}</p>
            </section>
          )}

          {info?.running && (
            <>
              {info.isHost && access && (
                <section>
                  <h3>
                    <KeyRound size={16} />
                    {t('access.section')}
                  </h3>
                  <Toggle label={t('access.require')} checked={access.required} onChange={(on) => void changeAccess({ required: on })} />
                  {access.required && access.code && (
                    <div className="access-code">
                      <span aria-label={t('access.section')}>
                        {access.code.slice(0, 3)}
                        <i />
                        {access.code.slice(3)}
                      </span>
                      <IconButton
                        label={t('access.copy')}
                        tipSide="none"
                        className="sm"
                        onClick={async () => {
                          if (await copyText(access.code ?? '')) toast('success', 'access.copied');
                        }}
                      >
                        <Copy size={14} />
                      </IconButton>
                      <IconButton label={t('access.regenerate')} tipSide="none" className="sm" disabled={busy} onClick={() => void changeAccess({ regenerate: true })}>
                        <RefreshCw size={14} />
                      </IconButton>
                    </div>
                  )}
                  <p className={cls('hint', !access.required && 'warn')}>{access.required ? t('access.hostHint') : t('access.offWarning')}</p>
                </section>
              )}

              <section>
                <h3>
                  <Link2 size={16} />
                  {t('sync.title')}
                </h3>
                {info.isHost ? (
                  <Toggle label={t('sync.toggle')} checked={sync} onChange={(on) => void toggleSync(on)} />
                ) : sync ? (
                  <Toggle label={t('sync.follow')} checked={syncFollow} onChange={setSyncFollow} />
                ) : null}
                <p className="hint">{info.isHost ? t('sync.hint') : sync ? t('sync.clientHint') : t('sync.clientOff')}</p>
              </section>

              {model && (
                <section>
                  <Toggle label={t('share.includeModel')} checked={includeModel} onChange={setIncludeModel} />
                  <p className="hint">{t('share.modelHint')}</p>
                </section>
              )}

              <section>
                <h3>
                  <Wifi size={16} />
                  {t('share.lan')}
                </h3>
                {lanUrl ? (
                  <div className="share-block">
                    <QrImage text={withModel(lanUrl)} />
                    <div className="share-side">
                      {lan.length > 1 && (
                        <div className="chip-tabs">
                          {lan.map((u, i) => (
                            <button key={u} type="button" className={cls('chip-tab', i === lanIndex && 'active')} onClick={() => setLanIndex(i)}>
                              {new URL(u).hostname}
                            </button>
                          ))}
                        </div>
                      )}
                      <LinkRow url={withModel(lanUrl)} />
                      <p className="hint">{t('share.lanHint')}</p>
                    </div>
                  </div>
                ) : (
                  <p className="hint">{t('share.noLan')}</p>
                )}
              </section>

              <section>
                <h3>
                  <Globe size={16} />
                  {t('share.public')}
                </h3>
                {tunnel?.state === 'on' && tunnel.url ? (
                  <div className="share-block">
                    <QrImage text={withModel(tunnel.url)} />
                    <div className="share-side">
                      <LinkRow url={withModel(tunnel.url)} />
                      {info.isHost && (
                        <button type="button" className="btn ghost sm" onClick={() => void toggleTunnel(false)}>
                          <Power size={13} />
                          {t('share.stop')}
                        </button>
                      )}
                    </div>
                  </div>
                ) : tunnel?.state === 'installing' ? (
                  <div className="tunnel-install">
                    <p className="hint with-spinner">
                      <span className="spinner small" />
                      {t('share.installing', { size: Math.round((tunnel.total ?? 0) / 1048576) })}
                    </p>
                    <div className="progress">
                      <div style={{ width: `${tunnel.total ? Math.round(((tunnel.received ?? 0) / tunnel.total) * 100) : 0}%` }} />
                    </div>
                    <div className="tunnel-install-foot">
                      <span>
                        {((tunnel.received ?? 0) / 1048576).toFixed(1)} / {((tunnel.total ?? 0) / 1048576).toFixed(1)} MB
                      </span>
                      <button type="button" className="btn ghost sm" onClick={() => void toggleTunnel(false)}>
                        {t('common.cancel')}
                      </button>
                    </div>
                  </div>
                ) : tunnel?.state === 'starting' ? (
                  <div className="tunnel-starting">
                    <p className="hint with-spinner">
                      <span className="spinner small" />
                      {t('share.starting')}
                    </p>
                    {/* cloudflared 的警告 / 错误实时显示出来，连不上时能看到原因 */}
                    {tunnel.detail && <code className="tunnel-detail">{tunnel.detail}</code>}
                    <button type="button" className="btn ghost sm" onClick={() => void toggleTunnel(false)}>
                      {t('common.cancel')}
                    </button>
                  </div>
                ) : info.isHost ? (
                  <button type="button" className="btn primary" onClick={() => void toggleTunnel(true)}>
                    <Globe size={15} />
                    {t('share.start')}
                  </button>
                ) : (
                  <p className="hint">{t('share.hostOnly')}</p>
                )}
                {tunnel?.state === 'missing' && <p className="hint warn">{t('share.missing', { cmd: installCmd })}</p>}
                {tunnel?.state === 'error' && (
                  <>
                    <p className="hint warn">{tunnel.error === 'timeout' ? t('share.timeout') : t('share.error', { detail: tunnel.error ?? '' })}</p>
                    {tunnel.detail && <code className="tunnel-detail">{tunnel.detail}</code>}
                  </>
                )}
                <p className="hint">{t('share.publicHint')}</p>
                {info.mode === 'dev' && info.isHost && <p className="hint warn">{t('share.devWarning')}</p>}
              </section>

              {desktop && info.isHost && (
                <section className="share-stop">
                  <p className="hint">{t('share.endsOnClose')}</p>
                  <button type="button" className="btn ghost sm" disabled={busy} onClick={() => void toggleRunning(false)}>
                    <Power size={13} />
                    {t('share.stopSharing')}
                  </button>
                </section>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
