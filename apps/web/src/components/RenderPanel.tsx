import { Aperture, Image as ImageIcon, Upload, X } from 'lucide-react';
import { ENVIRONMENT_PRESETS, type RenderSettings } from '@shibalens/core';
import { useState } from 'react';
import { cancelRender, importEnvironment, renderImage, setRenderMode, setRenderSettings } from '../actions';
import { useStore, useT } from '../store';
import { cls, Segmented, SliderField, Toggle } from './ui';

/** 右侧面板「渲染」标签页 */
export function RenderContent() {
  const t = useT();
  const lang = useStore((s) => s.lang);
  const settings = useStore((s) => s.renderSettings);
  const mode = useStore((s) => s.renderMode);
  const samples = useStore((s) => s.renderSamples);
  const renderLoading = useStore((s) => s.renderLoading);
  const rendering = useStore((s) => s.rendering);
  const [scale, setScale] = useState('2');
  const [quality, setQuality] = useState('256');
  const set = (patch: Partial<RenderSettings>) => setRenderSettings(patch);
  const nf = new Intl.NumberFormat(lang);

  return (
    <div className="info-body render-body">
      <section>
        <div className="section-head">{t('render.mode')}</div>
        <Segmented
          value={mode}
          onChange={(m) => void setRenderMode(m)}
          options={[
            { value: 'raster', label: t('render.raster') },
            { value: 'pathtrace', label: t('render.pathtrace') },
          ]}
        />
        {renderLoading ? (
          <p className="hint with-spinner">
            <span className="spinner small" />
            {t('render.loading')}
          </p>
        ) : mode === 'pathtrace' ? (
          <p className="hint">
            <Aperture size={13} className="inline-icon" /> {t('render.samples', { count: nf.format(samples) })}
          </p>
        ) : (
          <p className="hint">{t('render.hint')}</p>
        )}
      </section>

      <section>
        <div className="section-head">{t('render.environment')}</div>
        <div className="env-grid">
          {ENVIRONMENT_PRESETS.map((p) => (
            <button key={p} type="button" className={cls('env-card', settings.environment === p && 'active')} onClick={() => set({ environment: p })}>
              <span className={`env-preview env-${p}`} />
              <span>{t(`env.${p}`)}</span>
            </button>
          ))}
          <button type="button" className={cls('env-card', settings.environment === 'custom' && 'active')} onClick={() => void importEnvironment()}>
            <span className="env-preview env-custom">
              <Upload size={16} />
            </span>
            <span>{settings.environment === 'custom' ? t('env.custom') : t('render.importHdr')}</span>
          </button>
        </div>
        <SliderField label={t('render.intensity')} value={settings.environmentIntensity} min={0} max={3} format={(v) => v.toFixed(2)} onChange={(v) => set({ environmentIntensity: v })} />
        <SliderField label={t('render.rotation')} value={settings.environmentRotation} min={0} max={360} step={1} format={(v) => `${Math.round(v)}°`} onChange={(v) => set({ environmentRotation: v })} />
      </section>

      <section>
        <div className="section-head">{t('render.background')}</div>
        <div className="setting-row">
          <Segmented
            size="sm"
            value={settings.background}
            onChange={(b) => set({ background: b })}
            options={[
              { value: 'theme', label: t('render.bgTheme') },
              { value: 'environment', label: t('render.bgEnvironment') },
              { value: 'color', label: t('render.bgColor') },
            ]}
          />
          {settings.background === 'color' && <input type="color" value={settings.backgroundColor} onChange={(e) => set({ backgroundColor: e.target.value })} />}
        </div>
        <Toggle label={t('render.groundShadow')} checked={settings.groundShadow} onChange={(v) => set({ groundShadow: v })} />
        <Toggle label={t('render.headlight')} checked={settings.headlight} onChange={(v) => set({ headlight: v })} />
      </section>

      <section>
        <div className="section-head">{t('render.toneMapping')}</div>
        <Segmented
          size="sm"
          value={settings.toneMapping}
          onChange={(m) => set({ toneMapping: m })}
          options={[
            { value: 'neutral', label: 'Neutral' },
            { value: 'aces', label: 'ACES' },
            { value: 'agx', label: 'AgX' },
          ]}
        />
        <SliderField label={t('render.exposure')} value={settings.exposure} min={0.2} max={3} format={(v) => v.toFixed(2)} onChange={(v) => set({ exposure: v })} />
      </section>

      <section>
        <div className="section-head">{t('render.output')}</div>
        <div className="setting-row">
          <span className="slider-label">{t('render.resolution')}</span>
          <Segmented size="sm" value={scale} onChange={setScale} options={['1', '2', '4'].map((v) => ({ value: v, label: `${v}×` }))} />
        </div>
        <div className="setting-row">
          <span className="slider-label">{t('render.quality')}</span>
          <Segmented size="sm" value={quality} onChange={setQuality} options={['64', '256', '1024'].map((v) => ({ value: v, label: v }))} />
        </div>
        {rendering === null ? (
          <button type="button" className="btn primary render-btn" onClick={() => void renderImage(Number(scale), Number(quality))}>
            <ImageIcon size={15} />
            {t('render.start')}
          </button>
        ) : (
          <div className="render-progress">
            <div className="progress">
              <div style={{ width: `${Math.round(rendering * 100)}%` }} />
            </div>
            <span>{t('render.progress', { percent: Math.round(rendering * 100) })}</span>
            <button type="button" className="btn ghost sm" onClick={cancelRender}>
              <X size={13} />
              {t('render.cancel')}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
