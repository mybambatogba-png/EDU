import * as XLSX from 'xlsx';
import type {Student} from '../types';

export interface ParsedExcelRow {
  matricule: string;
  nom: string;
  prenom: string;
  classe: string;
  dateNaissance: string;
  telephoneParent: string;
  montantTotal: number;
  montantPaye: number;
}

function normalizeHeader(key: string): string {
  return key
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function pickField(record: Record<string, unknown>, candidates: string[]): string {
  for (const [rawKey, val] of Object.entries(record)) {
    const norm = normalizeHeader(rawKey);
    if (candidates.some((c) => norm === c || norm.includes(c))) {
      return String(val ?? '').trim();
    }
  }
  return '';
}

function parseMoney(raw: string): number {
  if (!raw) return 0;
  const cleaned = raw.replace(/[^\d.,-]/g, '').replace(',', '.');
  const num = Number(cleaned);
  return Number.isFinite(num) && num >= 0 ? Math.round(num) : 0;
}

export async function parseExcelStudentsFile(file: File): Promise<ParsedExcelRow[]> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, {type: 'array'});
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) {
    throw new Error('Le fichier Excel ne contient aucune feuille.');
  }
  const sheet = workbook.Sheets[firstSheetName];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {defval: ''});

  const parsed: ParsedExcelRow[] = [];
  for (const row of rawRows) {
    const matricule = pickField(row, ['matricule', 'id', 'code', 'numero']).toUpperCase();
    const nom = pickField(row, ['nom', 'lastname', 'surname']).toUpperCase();
    const prenom = pickField(row, ['prenom', 'prenoms', 'firstname']);
    const classe = pickField(row, ['classe', 'filiere', 'niveau', 'class', 'grade']);

    if (!matricule || !nom || !prenom || !classe) {
      continue;
    }

    const dateNaissance = pickField(row, ['datenaissance', 'naissance', 'dob', 'birthdate']);
    const telephoneParent = pickField(row, ['telephone', 'tel', 'phone', 'contact', 'parent']);
    const totalStr = pickField(row, ['montanttotal', 'totalscolarite', 'scolaritetotal', 'total']);
    const payeStr = pickField(row, ['montantpaye', 'paye', 'verse', 'regle', 'paid']);

    parsed.push({
      matricule,
      nom,
      prenom,
      classe,
      dateNaissance,
      telephoneParent,
      montantTotal: parseMoney(totalStr),
      montantPaye: parseMoney(payeStr),
    });
  }

  return parsed;
}

export function downloadExcelTemplate(students: Student[]): void {
  const data = (students.length > 0 ? students : [
    {
      matricule: 'EDU-2026-101',
      nom: 'KONAN',
      prenom: 'Awa',
      classe: 'Terminale S2',
      dateNaissance: '2008-05-14',
      telephoneParent: '+225 07 00 00 00 00',
      montantTotal: 350000,
      montantPaye: 350000,
    },
  ]).map((s) => ({
    Matricule: s.matricule,
    Nom: s.nom,
    Prenom: s.prenom,
    Classe: s.classe,
    DateNaissance: s.dateNaissance || '',
    TelephoneParent: s.telephoneParent || '',
    MontantTotal: s.montantTotal,
    MontantPaye: s.montantPaye,
  }));

  const worksheet = XLSX.utils.json_to_sheet(data);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Eleves_EDUKA');
  XLSX.writeFile(workbook, `eduka-modele-eleves-${new Date().toISOString().slice(0, 10)}.xlsx`);
}
