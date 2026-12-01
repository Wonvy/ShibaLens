import { useEffect, useState, type ReactNode } from 'react';
import { cadApplyConstraint, cadSetSelectionRelation, getCadDocument } from '../../cad/cadActions';
import { getAvailableConstraints, measureSelectionRelation } from '../../cad/constraints';
import type { CadEntity, SketchConstraintKind } from '../../cad/types';
import { useStore, useT } from '../../store';

function ConstraintGlyph({ kind }: { kind: SketchConstraintKind }): ReactNode {
  switch (kind) {
    case 'tangent':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <circle cx="9.5" cy="9.5" r="4.2" />
          <path d="M2 5.2H13.5" />
        </svg>
      );
    case 'parallel':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
          <path d="M4 13L10 3" />
          <path d="M8.5 13L14.5 3" />
        </svg>
      );
    case 'perpendicular':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <path d="M2.5 12.5H13.5" />
          <path d="M8 12.5V3" />
          <path d="M8 9.2H11.3V12.5" />
        </svg>
      );
    case 'concentric':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
          <circle cx="8" cy="8" r="5.5" />
          <circle cx="8" cy="8" r="2.2" />
        </svg>
      );
    case 'coincident':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <path d="M2.5 13L7 8.5" />
          <path d="M9 7.5L13.5 3" />
          <circle cx="8" cy="8" r="2" fill="currentColor" />
        </svg>
      );
    case 'collinear':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
          <path d="M2 13L6.5 8.5" />
          <path d="M9.5 5.5L14 1" />
          <path d="M7.5 7.5L8.5 6.5" strokeDasharray="1.5 1.5" />
        </svg>
      );
    case 'equal':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
          <path d="M3 6H13" />
          <path d="M3 10H13" />
        </svg>
      );
    case 'horizontal':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
          <path d="M2.5 8H13.5" />
          <circle cx="3" cy="8" r="1.2" fill="currentColor" />
          <circle cx="13" cy="8" r="1.2" fill="currentColor" />
        </svg>
      );
    case 'vertical':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
          <path d="M8 2.5V13.5" />
          <circle cx="8" cy="3" r="1.2" fill="currentColor" />
          <circle cx="8" cy="13" r="1.2" fill="currentColor" />
        </svg>
      );
    case 'midpoint':
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <path d="M2.5 12L13.5 4" />
          <polygon points="8,5.5 10.2,9.5 5.8,9.5" fill="currentColor" />
        </svg>
      );
  }
}

export function CadConstraintBar() {
  const t = useT();
  const selectedIds = useStore((s) => s.cadSelectedIds);
  const docVersion = useStore((s) => s.cadDocVersion);
  const cmdBuffer = useStore((s) => s.cadCmdBuffer);
  const measureResult = useStore((s) => s.cadMeasureResult);
  const cadTool = useStore((s) => s.cadTool);
  const unit = useStore((s) => s.model?.unit ?? 'mm');

  const [relInput, setRelInput] = useState('');

  const doc = getCadDocument();
  const orderedSelected: CadEntity[] = [];
  if (doc) {
    for (const id of selectedIds) {
      const e = doc.getEntity(id);
      if (e) orderedSelected.push(e);
    }
  }
  void docVersion;

  const constraints = getAvailableConstraints(orderedSelected);
  const relation = measureSelectionRelation(orderedSelected);

  useEffect(() => {
    setRelInput(relation ? relation.value.toFixed(relation.kind === 'angle' ? 1 : 2) : '');
  }, [relation?.kind, relation?.value]);

  if (!doc || cmdBuffer || measureResult || cadTool === 'fillet' || cadTool === 'array') return null;
  if (constraints.length === 0 && !relation) return null;

  return (
    <div className="panel cad-constraint-bar" role="toolbar" aria-label={t('cad.constraint.barTitle')}>
      {constraints.map((c) => (
        <button
          key={c}
          type="button"
          className="cad-constraint-btn"
          title={t(`cad.constraint.${c}` as never)}
          onClick={() => cadApplyConstraint(c)}
        >
          <ConstraintGlyph kind={c} />
          <span>{t(`cad.constraint.${c}` as never)}</span>
        </button>
      ))}
      {relation && (
        <form
          className="cad-rel-form"
          onSubmit={(e) => {
            e.preventDefault();
            const val = Number(relInput);
            if (Number.isFinite(val)) cadSetSelectionRelation(val);
          }}
        >
          <span className="muted">{relation.kind === 'angle' ? '∠' : 'D'}</span>
          <input
            type="number"
            step="any"
            value={relInput}
            onChange={(e) => setRelInput(e.target.value)}
            title={relation.kind === 'angle' ? t('cad.constraint.lockAngle') : t('cad.constraint.lockDist')}
          />
          <span className="muted">{relation.kind === 'angle' ? '°' : unit === 'unknown' ? 'mm' : unit}</span>
        </form>
      )}
    </div>
  );
}
