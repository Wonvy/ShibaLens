import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { focusDrawingText, searchDrawingTexts, toggleDrawingSearch } from '../actions';
import { useStore, useT } from '../store';
import { IconButton } from './ui';

export function DrawingSearch() {
  const t = useT();
  const open = useStore((s) => s.drawingSearchOpen);
  const model = useStore((s) => s.model);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
  }, [open]);

  useEffect(() => {
    setQuery('');
    setIndex(0);
  }, [model?.name, model?.activeLayout]);

  const hits = useMemo(() => (open && query.trim() ? searchDrawingTexts(query) : []), [open, query, model?.activeLayout]);

  useEffect(() => {
    setIndex(0);
    if (hits.length) focusDrawingText(hits[0]);
  }, [hits]);

  if (!open || !model) return null;

  const jump = (delta: number) => {
    if (!hits.length) return;
    const next = (index + delta + hits.length) % hits.length;
    setIndex(next);
    focusDrawingText(hits[next]);
  };

  return (
    <div className="panel drawing-search" role="search">
      <Search size={14} className="muted" />
      <input
        ref={inputRef}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={t('drawing.searchPlaceholder')}
        spellCheck={false}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            jump(e.shiftKey ? -1 : 1);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            toggleDrawingSearch(false);
          }
        }}
      />
      {query.trim() && (
        <span className="drawing-search-count">
          {hits.length ? `${index + 1}/${hits.length}` : '0'}
        </span>
      )}
      <IconButton label={t('drawing.searchPrev')} disabled={!hits.length} onClick={() => jump(-1)} tipSide="bottom" className="sm">
        <ChevronUp size={15} />
      </IconButton>
      <IconButton label={t('drawing.searchNext')} disabled={!hits.length} onClick={() => jump(1)} tipSide="bottom" className="sm">
        <ChevronDown size={15} />
      </IconButton>
      <IconButton label={t('common.close')} onClick={() => toggleDrawingSearch(false)} tipSide="bottom" className="sm">
        <X size={15} />
      </IconButton>
    </div>
  );
}
