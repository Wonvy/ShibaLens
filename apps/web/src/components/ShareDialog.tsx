import { Copy, Globe, Power, Wifi, X } from 'lucide-react';
import QRCode from 'qrcode';
import { useEffect, useRef, useState } from 'react';
import { copyText, fetchShareInfo, setTunnel, shareCurrentModel, type ShareInfo } from '../actions';
import { setState, toast, useStore, useT } from '../store';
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

/** 局域网 / 外网访问 */
export function ShareDialog() {
  const t = useT();
  const open = useStore((s) => s.shareOpen);
  const model = useStore((s) => s.model);
  const [info, setInfo] = useState<ShareInfo | null | undefined>(undefined);
  const [lanIndex, setLanIndex] = useState(0);
  const [includeModel, setIncludeModel] = useState(true);
  const [modelPath, setModelPath] = useState<string | null>(null);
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
      if (next?.tunnel.state === 'starting') timer.current = window.setTimeout(poll, 1000);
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
    if (next?.tunnel.state === 'starting') {
      clearTimeout(timer.current);
      const poll = async () => {
        const n = await fetchShareInfo();
        setInfo(n);
        if (n?.tunnel.state === 'starting') timer.current = window.setTimeout(poll, 1000);
      };
      timer.current = window.setTimeout(poll, 1000);
    }
  };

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

          {info && (
            <>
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
                ) : tunnel?.state === 'starting' ? (
                  <p className="hint with-spinner">
                    <span className="spinner small" />
                    {t('share.starting')}
                  </p>
                ) : info.isHost ? (
                  <button type="button" className="btn primary" onClick={() => void toggleTunnel(true)}>
                    <Globe size={15} />
                    {t('share.start')}
                  </button>
                ) : (
                  <p className="hint">{t('share.hostOnly')}</p>
                )}
                {tunnel?.state === 'missing' && <p className="hint warn">{t('share.missing', { cmd: installCmd })}</p>}
                {tunnel?.state === 'error' && <p className="hint warn">{t('share.error', { detail: tunnel.error ?? '' })}</p>}
                <p className="hint">{t('share.publicHint')}</p>
                {info.mode === 'dev' && info.isHost && <p className="hint warn">{t('share.devWarning')}</p>}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
