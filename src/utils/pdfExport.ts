import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import type {AppSettings, Student} from '../types';
import {generateHighContrastQr} from './qrEngine';

function formatMoney(amount: number, currency: string): string {
  return `${amount.toLocaleString('fr-FR')} ${currency}`;
}

function tuitionLabel(status: Student['scolariteStatut']): string {
  if (status === 'paye') return 'Payé';
  if (status === 'partiel') return 'Partiel';
  return 'Impayé';
}

export function exportStudentsPdf(
  students: Student[],
  settings: AppSettings,
  lastScanByStudent?: Record<string, string>,
): void {
  const doc = new jsPDF({orientation: 'landscape', unit: 'mm', format: 'a4'});
  const nowLabel = new Date().toLocaleDateString('fr-FR', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  });

  // Top Header Bar (Green + Orange accent line)
  doc.setFillColor(14, 107, 61);
  doc.rect(0, 0, 297, 26, 'F');
  doc.setFillColor(234, 88, 12);
  doc.rect(0, 26, 297, 2.2, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text(`EDUKA · ${settings.schoolName}`, 14, 12);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(
    `Registre des Élèves & Suivi Scolarité  |  Année : ${settings.academicYear}  |  Édité le ${nowLabel}`,
    14,
    20,
  );

  // Summary counts
  const paid = students.filter((s) => s.scolariteStatut === 'paye').length;
  const partial = students.filter((s) => s.scolariteStatut === 'partiel').length;
  const unpaid = students.filter((s) => s.scolariteStatut === 'impaye').length;
  const totalExpected = students.reduce((sum, s) => sum + s.montantTotal, 0);
  const totalCollected = students.reduce((sum, s) => sum + s.montantPaye, 0);

  doc.setTextColor(30, 41, 59);
  doc.setFontSize(9.5);
  doc.setFont('helvetica', 'bold');
  doc.text(
    `Effectif total : ${students.length}   |   Soldés : ${paid}   |   Partiels : ${partial}   |   Impayés : ${unpaid}   |   Encaissé : ${formatMoney(totalCollected, settings.currency)} / ${formatMoney(totalExpected, settings.currency)}`,
    14,
    36,
  );

  const rows = students.map((s, idx) => [
    String(idx + 1),
    s.matricule,
    s.nom,
    s.prenom,
    s.classe,
    s.telephoneParent || '—',
    formatMoney(s.montantPaye, settings.currency),
    formatMoney(s.montantTotal, settings.currency),
    tuitionLabel(s.scolariteStatut),
    lastScanByStudent?.[s.id] || 'Aucun',
  ]);

  autoTable(doc, {
    startY: 41,
    head: [
      [
        'N°',
        'Matricule',
        'Nom',
        'Prénom',
        'Classe / Filière',
        'Tél. Parent',
        'Montant Payé',
        'Total Scolarité',
        'Statut',
        'Dernier scan',
      ],
    ],
    body: rows,
    theme: 'grid',
    styles: {
      fontSize: 8.5,
      cellPadding: 2.8,
      textColor: [15, 23, 42],
      lineColor: [226, 232, 240],
      lineWidth: 0.2,
    },
    headStyles: {
      fillColor: [14, 107, 61],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252],
    },
    didParseCell: (data) => {
      if (data.section === 'body' && data.column.index === 8) {
        const val = String(data.cell.raw);
        if (val === 'Payé') {
          data.cell.styles.textColor = [14, 107, 61];
          data.cell.styles.fontStyle = 'bold';
        } else if (val === 'Partiel') {
          data.cell.styles.textColor = [234, 88, 12];
          data.cell.styles.fontStyle = 'bold';
        } else {
          data.cell.styles.textColor = [185, 28, 28];
          data.cell.styles.fontStyle = 'bold';
        }
      }
    },
    didDrawPage: (data) => {
      const pageCount = doc.getNumberOfPages();
      doc.setFontSize(8);
      doc.setTextColor(100, 116, 139);
      doc.text(
        `${settings.schoolName} — Document généré par EDUKA (${settings.schoolAddress || 'Administration'})`,
        14,
        202,
      );
      doc.text(`Page ${data.pageNumber} / ${pageCount}`, 270, 202);
    },
  });

  const safeSlug = settings.schoolName.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24);
  doc.save(`eduka-eleves-${safeSlug}-${new Date().toISOString().slice(0, 10)}.pdf`);
}

export async function exportAccessCardsPdf(students: Student[], settings: AppSettings): Promise<void> {
  const doc = new jsPDF({orientation: 'portrait', unit: 'mm', format: 'a4'});
  const cardW = 86;
  const cardH = 54;
  const marginX = 14;
  const marginY = 14;
  const gapX = 10;
  const gapY = 8;

  for (let i = 0; i < students.length; i++) {
    const slotOnPage = i % 8;
    if (i > 0 && slotOnPage === 0) {
      doc.addPage();
    }
    const col = slotOnPage % 2;
    const row = Math.floor(slotOnPage / 2);
    const x = marginX + col * (cardW + gapX);
    const y = marginY + row * (cardH + gapY);

    const s = students[i];
    const qrDataUrl = await generateHighContrastQr(s.qrCode || `EDU:${s.matricule}`, 260);

    // Card frame
    doc.setDrawColor(203, 213, 225);
    doc.setFillColor(255, 255, 255);
    doc.roundedRect(x, y, cardW, cardH, 3, 3, 'FD');

    // Green header band
    doc.setFillColor(14, 107, 61);
    doc.rect(x, y, cardW, 11, 'F');
    doc.setFillColor(234, 88, 12);
    doc.rect(x, y + 11, cardW, 1.4, 'F');

    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.text('CARTE D’ACCÈS EDUKA', x + 4, y + 5.2);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.8);
    doc.text(settings.schoolName.slice(0, 38), x + 4, y + 9.2);

    // QR Code on right
    doc.addImage(qrDataUrl, 'PNG', x + cardW - 31, y + 15.5, 27, 27);

    // Student details on left
    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.text(`${s.prenom} ${s.nom}`.slice(0, 24), x + 4, y + 20);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(71, 85, 105);
    doc.text(`Classe : ${s.classe.slice(0, 24)}`, x + 4, y + 26.5);

    doc.setFont('courier', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(234, 88, 12);
    doc.text(s.matricule, x + 4, y + 33.5);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(100, 116, 139);
    doc.text(`Année : ${settings.academicYear}`, x + 4, y + 41);
    doc.text(`Scolarité : ${tuitionLabel(s.scolariteStatut)}`, x + 4, y + 46);
  }

  doc.save(`eduka-cartes-qr-${new Date().toISOString().slice(0, 10)}.pdf`);
}
