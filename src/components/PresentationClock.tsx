import React, {useEffect, useState} from 'react';
import {Clock} from 'lucide-react';
import type {AppSettings, ClockSettings} from '../types';

export function resolveClockSettings(settings: AppSettings): ClockSettings {
  const today = new Date().toISOString().slice(0, 10);
  const c = settings.clockSettings;
  const enabled = c?.enabled ?? settings.showDigitalClock !== false;
  return {
    enabled,
    mode: c?.mode || 'live',
    showSeconds: Boolean(c?.showSeconds),
    showDate: c?.showDate !== false,
    timeFormat: c?.timeFormat === '12h' ? '12h' : '24h',
    label: c?.label?.trim() || 'Heure actuelle',
    theme: c?.theme || 'emerald',
    customDate: c?.customDate || today,
    customTime: c?.customTime || '08:00',
    offsetMinutes: Number.isFinite(c?.offsetMinutes) ? Number(c?.offsetMinutes) : 0,
  };
}

interface PresentationClockProps {
  settings: AppSettings;
}

export const PresentationClock: React.FC<PresentationClockProps> = ({settings}) => {
  const clock = resolveClockSettings(settings);
  const [now, setNow] = useState<Date>(() => new Date());

  useEffect(() => {
    if (!clock.enabled || clock.mode === 'fixed') return;
    const timer = setInterval(() => {
      setNow(new Date());
    }, 1000);
    return () => clearInterval(timer);
  }, [clock.enabled, clock.mode]);

  if (!clock.enabled) return null;

  let displayDate = now;
  if (clock.mode === 'offset') {
    displayDate = new Date(now.getTime() + clock.offsetMinutes * 60_000);
  } else if (clock.mode === 'fixed') {
    const candidate = new Date(`${clock.customDate}T${clock.customTime || '08:00'}:00`);
    if (!Number.isNaN(candidate.getTime())) {
      displayDate = candidate;
    }
  }

  const rawDate = displayDate.toLocaleDateString('fr-FR', {
    weekday: 'long',
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  });
  const formattedDate = rawDate.charAt(0).toUpperCase() + rawDate.slice(1);
  const formattedTime = displayDate.toLocaleTimeString('fr-FR', {
    hour: '2-digit',
    minute: '2-digit',
    ...(clock.showSeconds ? {second: '2-digit'} : {}),
    hour12: clock.timeFormat === '12h',
  });

  const themeClasses =
    clock.theme === 'orange'
      ? {
          container: 'border-orange-200 bg-orange-50/50',
          iconBox: 'border-orange-200 text-orange-600',
          timeText: 'text-orange-700',
        }
      : clock.theme === 'slate'
        ? {
            container: 'border-slate-200 bg-slate-50/80',
            iconBox: 'border-slate-200 text-slate-700',
            timeText: 'text-slate-900',
          }
        : {
            container: 'border-emerald-200/80 bg-emerald-50/40',
            iconBox: 'border-emerald-200 text-orange-600',
            timeText: 'text-[#0E6B3D]',
          };

  return (
    <div
      aria-label="Horloge numérique actuelle"
      className={`rounded-2xl border px-4 py-3 flex flex-wrap items-center justify-between gap-3 ${themeClasses.container}`}
    >
      <div className="flex items-center gap-3">
        <div
          className={`w-9 h-9 rounded-xl bg-white border flex items-center justify-center shrink-0 ${themeClasses.iconBox}`}
        >
          <Clock className="w-4 h-4" />
        </div>
        {clock.showDate ? (
          <div>
            <p className="text-xs font-medium text-slate-500">Date du jour</p>
            <p className="text-sm font-bold text-slate-900">{formattedDate}</p>
          </div>
        ) : (
          <div>
            <p className="text-xs font-medium text-slate-500">Établissement</p>
            <p className="text-sm font-bold text-slate-900">{settings.academicYear}</p>
          </div>
        )}
      </div>
      <div className="text-right ml-auto">
        <p className="text-[11px] font-medium text-slate-500">{clock.label}</p>
        <p
          className={`text-2xl sm:text-3xl font-mono font-bold tabular-nums leading-none mt-0.5 ${themeClasses.timeText}`}
        >
          {formattedTime}
        </p>
      </div>
    </div>
  );
};
