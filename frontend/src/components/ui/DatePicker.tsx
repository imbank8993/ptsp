'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useCallback, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Calendar, MousePointer } from 'lucide-react';
import './DatePicker.css';

export interface DatePickerProps {
  value: string; // 'yyyy-mm-dd' or '' (pada mode rentang: tanggal mulai)
  onChange: (value: string) => void;
  /** Mode rentang: pilih tanggal mulai lalu tanggal selesai (atau "1 Hari Saja"). */
  isRange?: boolean;
  valueEnd?: string; // mode rentang: tanggal selesai
  onChangeRange?: (start: string, end: string) => void;
  placeholder?: string;
  className?: string;
  style?: CSSProperties;
  disabled?: boolean;
  required?: boolean;
  /** Pesan validasi native ketika `required` dan belum dipilih. */
  requiredMessage?: string;
  min?: string; // 'yyyy-mm-dd'
  max?: string; // 'yyyy-mm-dd'
  /** Bulan yang ditampilkan saat belum ada nilai (default: hari ini, dibatasi min/max). */
  defaultViewDate?: string;
  /** Tampilan awal saat belum ada nilai, mis. 'years' untuk tanggal lahir. */
  initialMode?: 'days' | 'months' | 'years';
  id?: string;
  name?: string;
  nameEnd?: string;
  title?: string;
  placement?: 'top' | 'bottom';
}

const BULAN = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
];
const HARI_PENDEK = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
const PANEL_WIDTH = 292;
const PANEL_ESTIMATE = { single: 350, range: 440 };

function parseISO(v?: string): Date | null {
  if (!v) return null;
  const clean = String(v).slice(0, 10);
  const parts = clean.split('-').map(Number);
  const [y, m, d] = parts;
  if (!y || !m || !d) return null;
  const date = new Date(y, m - 1, d);
  return isNaN(date.getTime()) ? null : date;
}

function toISO(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function fmtDisplay(v?: string): string {
  const d = parseISO(v);
  if (!d) return '';
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
}

function calcDays(startISO?: string, endISO?: string): number {
  if (!startISO) return 0;
  const s = parseISO(startISO);
  const e = parseISO(endISO || startISO);
  if (!s || !e) return 0;
  const diff = Math.round((e.getTime() - s.getTime()) / (1000 * 3600 * 24));
  return diff >= 0 ? diff + 1 : 0;
}

function startOfToday(): Date {
  const t = new Date();
  t.setHours(0, 0, 0, 0);
  return t;
}

export default function DatePicker({
  value,
  onChange,
  isRange = false,
  valueEnd = '',
  onChangeRange,
  placeholder = 'dd/mm/yyyy',
  className = '',
  style,
  disabled,
  required,
  requiredMessage,
  min,
  max,
  defaultViewDate,
  initialMode = 'days',
  id,
  name,
  nameEnd,
  title,
  placement: placementProp,
}: DatePickerProps) {
  const [open, setOpen] = useState(false);
  const [viewDate, setViewDate] = useState<Date>(() => parseISO(value) || new Date());
  const [mode, setMode] = useState<'days' | 'months' | 'years'>('days');
  const [coords, setCoords] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [today, setToday] = useState<Date>(() => startOfToday());
  const [invalid, setInvalid] = useState(false);

  // Draft pilihan rentang (baru disimpan ke parent saat commit)
  const [rangeStart, setRangeStart] = useState<string>('');
  const [rangeEnd, setRangeEnd] = useState<string>('');
  const [hoverIso, setHoverIso] = useState<string>('');
  const [isPickingEnd, setIsPickingEnd] = useState<boolean>(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const proxyRef = useRef<HTMLInputElement>(null);

  const minD = useMemo(() => parseISO(min), [min]);
  const maxD = useMemo(() => parseISO(max), [max]);
  const selected = useMemo(() => parseISO(value), [value]);
  const effectiveEnd = isRange ? valueEnd || value : '';

  function isDisabledDate(d: Date) {
    if (minD && d < minD) return true;
    if (maxD && d > maxD) return true;
    return false;
  }

  const updateCoords = useCallback(() => {
    if (!rootRef.current) return;
    const rect = rootRef.current.getBoundingClientRect();
    const measured = panelRef.current?.offsetHeight;
    const panelHeight = measured && measured > 0 ? measured : isRange ? PANEL_ESTIMATE.range : PANEL_ESTIMATE.single;
    const spaceBelow = window.innerHeight - rect.bottom;
    const placeTop =
      placementProp === 'top' ||
      (placementProp !== 'bottom' && spaceBelow < panelHeight + 12 && rect.top > panelHeight + 12);

    let top = placeTop ? Math.max(10, rect.top - panelHeight - 6) : rect.bottom + 6;
    if (!placeTop && top + panelHeight > window.innerHeight - 10) {
      top = Math.max(10, window.innerHeight - panelHeight - 10);
    }

    let left = rect.left;
    if (left + PANEL_WIDTH > window.innerWidth - 12) {
      left = Math.max(12, window.innerWidth - PANEL_WIDTH - 12);
    }
    if (left < 12) left = 12;

    setCoords((prev) => (prev.top === top && prev.left === left ? prev : { top, left }));
  }, [placementProp, isRange]);

  // Reset draft hanya saat panel dibuka (bukan setiap value berubah)
  useEffect(() => {
    if (!open) return;
    const now = startOfToday();
    setToday(now);
    let initialView = parseISO(value) || parseISO(defaultViewDate) || now;
    if (!value) {
      if (minD && initialView < minD) initialView = minD;
      if (maxD && initialView > maxD) initialView = maxD;
    }
    setViewDate(initialView);
    setMode(value ? 'days' : initialMode);
    setRangeStart(value || '');
    setRangeEnd(isRange ? valueEnd || value || '' : '');
    setIsPickingEnd(false);
    setHoverIso('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Posisi panel memakai tinggi panel yang sebenarnya (mode rentang lebih tinggi)
  useLayoutEffect(() => {
    if (open) updateCoords();
  }, [open, mode, isPickingEnd, rangeStart, viewDate, updateCoords]);

  useEffect(() => {
    if (!open) return;
    const handleScrollOrResize = () => updateCoords();
    window.addEventListener('scroll', handleScrollOrResize, true);
    window.addEventListener('resize', handleScrollOrResize);
    return () => {
      window.removeEventListener('scroll', handleScrollOrResize, true);
      window.removeEventListener('resize', handleScrollOrResize);
    };
  }, [open, updateCoords]);

  // Validasi native: hapus pesan kustom begitu nilai terisi
  useEffect(() => {
    proxyRef.current?.setCustomValidity('');
    if (value) setInvalid(false);
  }, [value]);

  const commitRange = useCallback(
    (start: string, end: string) => {
      let finalStart = start;
      let finalEnd = end || start;
      if (finalStart && finalEnd && finalStart > finalEnd) {
        [finalStart, finalEnd] = [finalEnd, finalStart];
      }
      if (onChangeRange) {
        onChangeRange(finalStart, finalEnd);
      } else {
        onChange(finalStart);
      }
      setIsPickingEnd(false);
      setOpen(false);
    },
    [onChange, onChangeRange],
  );

  // Menutup panel. Pada mode rentang, bila baru tanggal mulai yang dipilih,
  // simpan sebagai rentang 1 hari agar pilihan pemohon tidak hilang diam-diam.
  const draftRef = useRef({ isRange, isPickingEnd, rangeStart });
  draftRef.current = { isRange, isPickingEnd, rangeStart };
  const closePanel = useCallback(() => {
    const d = draftRef.current;
    if (d.isRange && d.isPickingEnd && d.rangeStart) {
      commitRange(d.rangeStart, d.rangeStart);
      return;
    }
    setOpen(false);
  }, [commitRange]);

  useEffect(() => {
    if (!open) return;
    function onDocClick(e: MouseEvent) {
      const target = e.target as Node;
      if (
        rootRef.current &&
        !rootRef.current.contains(target) &&
        panelRef.current &&
        !panelRef.current.contains(target)
      ) {
        closePanel();
      }
    }
    function onEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') closePanel();
    }
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onEsc);
    };
  }, [open, closePanel]);

  const days = useMemo(() => {
    const y = viewDate.getFullYear(),
      m = viewDate.getMonth();
    const startOffset = new Date(y, m, 1).getDay();
    const start = new Date(y, m, 1 - startOffset);
    return Array.from(
      { length: 42 },
      (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i)
    );
  }, [viewDate]);

  const years = useMemo(() => {
    const base = Math.floor(viewDate.getFullYear() / 12) * 12;
    return Array.from({ length: 12 }, (_, i) => base - 1 + i);
  }, [viewDate]);

  function selectDay(d: Date) {
    if (isDisabledDate(d)) return;
    const iso = toISO(d);

    if (!isRange) {
      onChange(iso);
      setOpen(false);
      return;
    }

    if (!isPickingEnd) {
      setRangeStart(iso);
      setRangeEnd(iso);
      setIsPickingEnd(true);
    } else if (iso < rangeStart) {
      // Klik sebelum tanggal mulai: jadikan tanggal mulai baru
      setRangeStart(iso);
      setRangeEnd(iso);
      setIsPickingEnd(true);
    } else {
      setRangeEnd(iso);
      commitRange(rangeStart, iso);
    }
  }

  function handleToday() {
    const now = startOfToday();
    setToday(now);
    if (isDisabledDate(now)) return;
    const iso = toISO(now);
    if (isRange) {
      // Saat sedang memilih tanggal selesai, "Hari ini" dipakai sebagai tanggal selesai
      if (isPickingEnd && rangeStart && rangeStart <= iso) {
        commitRange(rangeStart, iso);
      } else {
        commitRange(iso, iso);
      }
    } else {
      onChange(iso);
      setOpen(false);
    }
  }

  function handleClear() {
    if (isRange) {
      if (onChangeRange) onChangeRange('', '');
      else onChange('');
    } else {
      onChange('');
    }
    setIsPickingEnd(false);
    setOpen(false);
  }

  function handleConfirmSingleDay() {
    if (rangeStart) {
      commitRange(rangeStart, rangeStart);
    }
  }

  const activeEffectiveEnd =
    isPickingEnd && hoverIso && hoverIso >= rangeStart ? hoverIso : rangeEnd;

  const todayDisabled = isDisabledDate(today);

  let triggerText = placeholder;
  if (value) {
    if (isRange && effectiveEnd && effectiveEnd !== value) {
      const count = calcDays(value, effectiveEnd);
      triggerText = `${fmtDisplay(value)} — ${fmtDisplay(effectiveEnd)} (${count} Hari)`;
    } else {
      triggerText = isRange ? `${fmtDisplay(value)} (1 Hari)` : fmtDisplay(value);
    }
  }

  return (
    <div className={`dpk-root ${className}`} ref={rootRef}>
      <button
        type="button"
        id={id}
        className={`dpk-trigger${disabled ? ' dpk-disabled' : ''}${open ? ' dpk-open' : ''}${invalid ? ' dpk-invalid' : ''}`}
        onClick={() => {
          if (disabled) return;
          if (open) closePanel();
          else setOpen(true);
        }}
        disabled={disabled}
        style={style}
        title={title}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <svg className="dpk-icon" width="16" height="16" viewBox="0 0 24 24" fill="none">
          <rect x="3" y="5" width="18" height="16" rx="4" stroke="currentColor" strokeWidth="1.7" />
          <path d="M3 9.5H21" stroke="currentColor" strokeWidth="1.7" />
          <path
            d="M8 3V6.5M16 3V6.5"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
          />
        </svg>
        <span className={value ? 'dpk-value' : 'dpk-placeholder'}>{triggerText}</span>
      </button>

      {/* Input bayangan agar `required` ikut divalidasi browser saat form disubmit */}
      {required && !disabled && (
        <input
          ref={proxyRef}
          className="dpk-required-proxy"
          tabIndex={-1}
          aria-hidden="true"
          required
          value={value}
          onChange={() => undefined}
          onInvalid={(e) => {
            e.currentTarget.setCustomValidity(requiredMessage || 'Silakan pilih tanggal terlebih dahulu.');
            setInvalid(true);
          }}
        />
      )}
      {name && <input type="hidden" name={name} value={value} />}
      {isRange && nameEnd && <input type="hidden" name={nameEnd} value={effectiveEnd} />}

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={panelRef}
            className="dpk-panel"
            style={{
              position: 'fixed',
              top: `${coords.top}px`,
              left: `${coords.left}px`,
              zIndex: 999999,
            }}
            role="dialog"
          >
            {isRange && (
              <div className="dpk-range-header">
                <span className="dpk-range-hint">
                  {isPickingEnd ? (
                    <span className="inline-flex items-center gap-1">
                      <MousePointer className="w-3.5 h-3.5 text-[#005599] dark:text-[#4da6ff]" />
                      <span>Pilih tanggal selesai...</span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1">
                      <Calendar className="w-3.5 h-3.5 text-[#005599] dark:text-[#4da6ff]" />
                      <span>Pilih tanggal / rentang</span>
                    </span>
                  )}
                </span>
                {isPickingEnd && (
                  <button
                    type="button"
                    className="dpk-badge-btn"
                    onClick={handleConfirmSingleDay}
                  >
                    1 Hari Saja
                  </button>
                )}
              </div>
            )}
            {mode === 'days' && (
              <>
                <div className="dpk-header">
                  <button
                    type="button"
                    className="dpk-nav"
                    onClick={() =>
                      setViewDate((d) => new Date(d.getFullYear(), d.getMonth() - 1, 1))
                    }
                    aria-label="Bulan sebelumnya"
                  >
                    ‹
                  </button>
                  <button
                    type="button"
                    className="dpk-title"
                    onClick={() => setMode('months')}
                  >
                    {BULAN[viewDate.getMonth()]} {viewDate.getFullYear()}
                  </button>
                  <button
                    type="button"
                    className="dpk-nav"
                    onClick={() =>
                      setViewDate((d) => new Date(d.getFullYear(), d.getMonth() + 1, 1))
                    }
                    aria-label="Bulan berikutnya"
                  >
                    ›
                  </button>
                </div>
                <div className="dpk-weekdays">
                  {HARI_PENDEK.map((h) => (
                    <span key={h}>{h}</span>
                  ))}
                </div>
                <div className="dpk-days" onMouseLeave={() => setHoverIso('')}>
                  {days.map((d, i) => {
                    const iso = toISO(d);
                    const inMonth = d.getMonth() === viewDate.getMonth();
                    const isToday = iso === toISO(today);
                    const dis = isDisabledDate(d);

                    let dayClasses = 'dpk-day';
                    if (!inMonth) dayClasses += ' dpk-day-muted';
                    if (isToday) dayClasses += ' dpk-day-today';

                    if (!isRange) {
                      if (selected && iso === toISO(selected))
                        dayClasses += ' dpk-day-selected';
                    } else {
                      const isStart = iso === rangeStart;
                      const isEnd = iso === activeEffectiveEnd;
                      const isInRange =
                        rangeStart &&
                        activeEffectiveEnd &&
                        iso > rangeStart &&
                        iso < activeEffectiveEnd;

                      if (isStart && isEnd) {
                        dayClasses += ' dpk-day-selected';
                      } else if (isStart) {
                        dayClasses += ' dpk-day-range-start';
                      } else if (isEnd) {
                        dayClasses += ' dpk-day-range-end';
                      } else if (isInRange) {
                        dayClasses += ' dpk-day-in-range';
                      }
                    }

                    return (
                      <button
                        type="button"
                        key={i}
                        className={dayClasses}
                        disabled={dis}
                        onClick={() => selectDay(d)}
                        onMouseEnter={() => {
                          if (isRange && isPickingEnd) setHoverIso(iso);
                        }}
                      >
                        {d.getDate()}
                      </button>
                    );
                  })}
                </div>

                {isRange && rangeStart && (
                  <div className="dpk-range-summary">
                    <div className="dpk-range-text">
                      {rangeStart &&
                      activeEffectiveEnd &&
                      rangeStart !== activeEffectiveEnd ? (
                        <>
                          <b>{fmtDisplay(rangeStart)}</b> s/d{' '}
                          <b>{fmtDisplay(activeEffectiveEnd)}</b> (
                          {calcDays(rangeStart, activeEffectiveEnd)} Hari)
                        </>
                      ) : (
                        <>
                          <b>{fmtDisplay(rangeStart)}</b> (1 Hari)
                        </>
                      )}
                    </div>
                    {isPickingEnd && (
                      <div className="dpk-range-tip">
                        Menutup kalender sekarang akan menyimpan 1 hari.
                      </div>
                    )}
                  </div>
                )}

                <div className="dpk-footer">
                  <button
                    type="button"
                    className="dpk-link"
                    onClick={handleToday}
                    disabled={todayDisabled}
                    style={todayDisabled ? { opacity: 0.4, cursor: 'not-allowed' } : undefined}
                  >
                    Hari ini
                  </button>
                  {value && (
                    <button
                      type="button"
                      className="dpk-link dpk-link-muted"
                      onClick={handleClear}
                    >
                      Bersihkan
                    </button>
                  )}
                </div>
              </>
            )}
            {mode === 'months' && (
              <>
                <div className="dpk-header">
                  <button
                    type="button"
                    className="dpk-nav"
                    onClick={() =>
                      setViewDate((d) => new Date(d.getFullYear() - 1, d.getMonth(), 1))
                    }
                    aria-label="Tahun sebelumnya"
                  >
                    ‹
                  </button>
                  <button
                    type="button"
                    className="dpk-title"
                    onClick={() => setMode('years')}
                  >
                    {viewDate.getFullYear()}
                  </button>
                  <button
                    type="button"
                    className="dpk-nav"
                    onClick={() =>
                      setViewDate((d) => new Date(d.getFullYear() + 1, d.getMonth(), 1))
                    }
                    aria-label="Tahun berikutnya"
                  >
                    ›
                  </button>
                </div>
                <div className="dpk-grid-3">
                  {BULAN.map((b, i) => (
                    <button
                      type="button"
                      key={b}
                      className={`dpk-cell${
                        i === viewDate.getMonth() ? ' dpk-cell-selected' : ''
                      }`}
                      onClick={() => {
                        setViewDate((d) => new Date(d.getFullYear(), i, 1));
                        setMode('days');
                      }}
                    >
                      {b.slice(0, 3)}
                    </button>
                  ))}
                </div>
              </>
            )}
            {mode === 'years' && (
              <>
                <div className="dpk-header">
                  <button
                    type="button"
                    className="dpk-nav"
                    onClick={() =>
                      setViewDate((d) => new Date(d.getFullYear() - 12, d.getMonth(), 1))
                    }
                    aria-label="12 tahun sebelumnya"
                  >
                    ‹
                  </button>
                  <span className="dpk-title dpk-title-static">
                    {years[0]} – {years[years.length - 1]}
                  </span>
                  <button
                    type="button"
                    className="dpk-nav"
                    onClick={() =>
                      setViewDate((d) => new Date(d.getFullYear() + 12, d.getMonth(), 1))
                    }
                    aria-label="12 tahun berikutnya"
                  >
                    ›
                  </button>
                </div>
                <div className="dpk-grid-3">
                  {years.map((y) => (
                    <button
                      type="button"
                      key={y}
                      className={`dpk-cell${
                        y === viewDate.getFullYear() ? ' dpk-cell-selected' : ''
                      }`}
                      onClick={() => {
                        setViewDate((d) => new Date(y, d.getMonth(), 1));
                        setMode('months');
                      }}
                    >
                      {y}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>,
          document.body
        )}
    </div>
  );
}

export { DatePicker };
