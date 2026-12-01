import React, {useEffect, useState} from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CalendarRange,
  CheckCircle2,
  Clock,
  Code2,
  QrCode,
  ScanFace,
  ShieldCheck,
  Users,
  Volume2,
} from 'lucide-react';
import type {PublicBootstrapData} from '../types';
import {PWAInstallButton} from './PWAInstallButton';

interface PresentationViewProps {
  data: PublicBootstrapData;
  onOpenScanner: () => void;
  onRequestAdmin: () => void;
  onRequestDev: () => void;
}

export const PresentationView: React.FC<PresentationViewProps> = ({
  data,
  onOpenScanner,
  onRequestAdmin,
  onRequestDev,
}) => {
  const {settings, period, stats} = data;
  const showClock = settings.showDigitalClock !== false;
  const [now, setNow] = useState<Date>(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => {
      setNow(new Date());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const rawDate = now.toLocaleDateString('fr-FR', {
    weekday: 'long',
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  });
  const formattedDate = rawDate.charAt(0).toUpperCase() + rawDate.slice(1);
  const formattedTime = now.toLocaleTimeString('fr-FR', {
    hour: '2-digit',
    minute: '2-digit',
  });

  return (
    <div className="space-y-8 pb-8">
      {!period.isOpen && (
        <div
          role="alert"
          className="rounded-2xl bg-orange-50 border border-orange-300 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-orange-600 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-bold text-orange-950">Accès au scan temporairement suspendu</p>
              <p className="text-xs text-orange-800 mt-0.5">{period.reason}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onRequestDev}
            className="px-4 py-2 rounded-xl bg-orange-600 text-white text-xs font-semibold hover:bg-orange-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Paramétrer la période
          </button>
        </div>
      )}

      {/* Hero Split Presentation */}
      <section className="rounded-3xl border border-slate-200 bg-white overflow-hidden">
        <div className="grid grid-cols-1 lg:grid-cols-12 items-stretch">
          <div className="lg:col-span-7 p-6 sm:p-10 flex flex-col justify-between gap-8">
            <div className="space-y-5">
              {/* Establishment Header Line */}
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-semibold text-emerald-800">
                <span>Application Mobile EDUKA</span>
                <span aria-hidden="true" className="text-slate-300">/</span>
                <span>{settings.academicYear}</span>
                <span aria-hidden="true" className="text-slate-300">/</span>
                <span>
                  {settings.usagePeriod.startDate} au {settings.usagePeriod.endDate}
                </span>
              </div>

              {showClock && (
                <div
                  aria-label="Horloge numérique actuelle"
                  className="rounded-2xl border border-emerald-200/80 bg-emerald-50/40 px-4 py-3 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-xl bg-white border border-emerald-200 flex items-center justify-center text-orange-600 shrink-0">
                      <Clock className="w-4 h-4" />
                    </div>
                    <div>
                      <p className="text-xs font-medium text-slate-500">Date du jour</p>
                      <p className="text-sm font-bold text-slate-900">{formattedDate}</p>
                    </div>
                  </div>
                  <div className="text-right">
                    <p className="text-[11px] font-medium text-slate-500">Heure actuelle</p>
                    <p className="text-2xl sm:text-3xl font-mono font-bold text-[#0E6B3D] tabular-nums leading-none mt-0.5">
                      {formattedTime}
                    </p>
                  </div>
                </div>
              )}

              <div className="space-y-3">
                <h1 className="text-3xl sm:text-4xl lg:text-[46px] font-display font-extrabold text-[#0E6B3D] tracking-tight leading-[1.08] [text-wrap:balance]">
                  {settings.schoolName}
                </h1>
                <p className="text-base sm:text-lg font-bold text-orange-600 tracking-tight">
                  Contrôle d’accès scolaire par carte QR et suivi de scolarité
                </p>
                <p className="text-sm sm:text-base text-slate-600 leading-relaxed max-w-2xl">
                  {settings.schoolSubtitle}. Présentez simplement la carte d’accès devant la caméra avant du
                  téléphone pour afficher l’identité de l’élève, enregistrer sa présence en base de données
                  et émettre immédiatement le bip sonore de paiement ou de non-paiement.
                </p>
              </div>
            </div>

            {/* Required Primary Actions: Scanner + Mot de passe Admin + Code Développeur */}
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-3">
                <button
                  type="button"
                  onClick={onOpenScanner}
                  className="min-h-[48px] px-6 py-3 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-sm font-bold flex items-center justify-center gap-2.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <ScanFace className="w-5 h-5 shrink-0" />
                  <span>Scanner Caméra Avant</span>
                  <ArrowRight className="w-4 h-4 shrink-0" />
                </button>

                <button
                  type="button"
                  onClick={onRequestAdmin}
                  className="min-h-[48px] px-5 py-3 rounded-xl bg-[#0E6B3D] hover:bg-emerald-900 text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <ShieldCheck className="w-4 h-4 shrink-0" />
                  <span>Mot de passe Administrateur</span>
                </button>

                <button
                  type="button"
                  onClick={onRequestDev}
                  className="min-h-[48px] px-5 py-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-sm font-semibold flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Code2 className="w-4 h-4 text-orange-600 shrink-0" />
                  <span>Code d’accès Développeur</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                  <span>{settings.schoolAddress}</span>
                  {settings.schoolPhone && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">{settings.schoolPhone}</span>
                    </>
                  )}
                </div>
                <PWAInstallButton variant="compact" />
              </div>
            </div>
          </div>

          {/* Right Media Column */}
          <div className="lg:col-span-5 relative min-h-[260px] lg:min-h-full bg-emerald-900 overflow-hidden">
            <img
              src="/src/assets/images/edu_campus_hero_1795952715727.jpg"
              alt={`Campus de ${settings.schoolName}`}
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-emerald-950/90 via-emerald-950/35 to-transparent flex flex-col justify-end p-6 text-white">
              <div className="flex items-center gap-3 mb-2">
                <img
                  src="/src/assets/images/eduka_logo_emblem_1796138179087.jpg"
                  alt="Emblème EDUKA"
                  referrerPolicy="no-referrer"
                  className="w-12 h-12 rounded-xl object-cover border border-white/30 shadow-md"
                />
                <div>
                  <p className="text-sm font-bold leading-tight">EDUKA Mobile</p>
                  <p className="text-xs text-emerald-100">Etudiants et élèves des établissements</p>
                </div>
              </div>
              <p className="text-xs text-white/90 leading-relaxed">
                Pointage instantané des entrées sans contact, alertes sonores de scolarité et exports PDF / Excel.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* 4-Column Live KPI Strip */}
      <section aria-label="Indicateurs de l'établissement" className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between text-slate-500 mb-2">
            <span className="text-xs font-medium">Élèves inscrits</span>
            <Users className="w-4 h-4 text-[#0E6B3D]" />
          </div>
          <p className="text-2xl sm:text-3xl font-display font-bold text-slate-900 tabular-nums">
            {stats.totalStudents}
          </p>
          <p className="text-xs text-slate-500 mt-1">Base de données active</p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between text-slate-500 mb-2">
            <span className="text-xs font-medium">Présents aujourd’hui</span>
            <CheckCircle2 className="w-4 h-4 text-[#0E6B3D]" />
          </div>
          <p className="text-2xl sm:text-3xl font-display font-bold text-[#0E6B3D] tabular-nums">
            {stats.presentToday}
          </p>
          <p className="text-xs text-slate-500 mt-1 tabular-nums">
            {stats.absentToday} non pointé{stats.absentToday > 1 ? 's' : ''}
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between text-slate-500 mb-2">
            <span className="text-xs font-medium">Scolarité soldée</span>
            <QrCode className="w-4 h-4 text-orange-600" />
          </div>
          <p className="text-2xl sm:text-3xl font-display font-bold text-slate-900 tabular-nums">
            {stats.paidCount}
          </p>
          <p className="text-xs text-slate-500 mt-1 tabular-nums">
            {stats.partialCount} partiel · {stats.unpaidCount} impayé
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between text-slate-500 mb-2">
            <span className="text-xs font-medium">Bip & Période</span>
            <CalendarRange className="w-4 h-4 text-orange-600" />
          </div>
          <p className="text-lg sm:text-xl font-display font-bold text-slate-900">
            {period.isOpen ? 'Système Actif' : 'Hors Période'}
          </p>
          <p className="text-xs text-slate-500 mt-1 flex items-center gap-1.5 tabular-nums">
            <Volume2 className="w-3.5 h-3.5 text-orange-600 shrink-0" />
            <span>Volume sonore {settings.sound.volume}%</span>
          </p>
        </div>
      </section>

      {/* Feature Architecture Overview (3 clean blocks) */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-5">
        <article className="rounded-2xl border border-slate-200 bg-white p-6 space-y-2.5">
          <div className="w-10 h-10 rounded-xl bg-orange-50 text-orange-600 flex items-center justify-center">
            <ScanFace className="w-5 h-5" />
          </div>
          <h2 className="text-base font-bold text-slate-900">Scan QR Caméra Avant</h2>
          <p className="text-sm text-slate-600 leading-relaxed">
            Détection automatique sans appui : l’élève présente sa carte face à l’écran du téléphone. Sa photo,
            son matricule et sa classe s’affichent instantanément avec le signal sonore adapté.
          </p>
        </article>

        <article className="rounded-2xl border border-slate-200 bg-white p-6 space-y-2.5">
          <div className="w-10 h-10 rounded-xl bg-emerald-50 text-[#0E6B3D] flex items-center justify-center">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <h2 className="text-base font-bold text-slate-900">Administration, PDF & Excel</h2>
          <p className="text-sm text-slate-600 leading-relaxed">
            L’administrateur met à jour les fiches élèves, suit les absences et présences quotidiennes,
            télécharge les listes en PDF réutilisable ou importe un fichier Excel depuis un ordinateur.
          </p>
        </article>

        <article className="rounded-2xl border border-slate-200 bg-white p-6 space-y-2.5">
          <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-800 flex items-center justify-center">
            <Code2 className="w-5 h-5" />
          </div>
          <h2 className="text-base font-bold text-slate-900">Paramétrage Développeur</h2>
          <p className="text-sm text-slate-600 leading-relaxed">
            Personnalisation de l’établissement, de la période d’utilisation autorisée, du volume principal et
            des signaux sonores distincts de paiement et de non-paiement.
          </p>
        </article>
      </section>
    </div>
  );
};
