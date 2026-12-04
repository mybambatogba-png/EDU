import type {Student} from '../types';

export type PhotoMatchStrategy =
  | 'auto'
  | 'matricule'
  | 'name_dob'
  | 'name'
  | 'identifier';

export const PHOTO_MATCH_STRATEGY_LABELS: Array<{
  value: PhotoMatchStrategy;
  label: string;
  hint: string;
}> = [
  {
    value: 'auto',
    label: 'Automatique (Tous critères)',
    hint: 'Détecte Matricule, Nom + Prénoms + Date de naissance, Nom + Prénoms, Téléphone ou ID.',
  },
  {
    value: 'matricule',
    label: 'Par Matricule',
    hint: 'Ex : EDU-2026-001.jpg, photo_EDU-2026-001.png',
  },
  {
    value: 'name_dob',
    label: 'Par Nom, Prénoms & Date de naissance',
    hint: 'Ex : KOUASSI_Yannick_2008-04-12.jpg ou Yannick KOUASSI 12-04-2008.jpg',
  },
  {
    value: 'name',
    label: 'Par Nom & Prénoms',
    hint: 'Ex : KOUASSI_Yannick.jpg ou Diallo Aminata.png',
  },
  {
    value: 'identifier',
    label: 'Par autre identifiant (Téléphone / QR / ID)',
    hint: 'Ex : 0708123456.jpg, stu-001.jpg ou EDU_EDU-2026-001.png',
  },
];

function stripExtension(fileName: string): string {
  const lastDot = fileName.lastIndexOf('.');
  return lastDot > 0 ? fileName.slice(0, lastDot) : fileName;
}

function normalizeWords(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function compactAlphaNum(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function digitsOnly(value: string): string {
  return value.replace(/\D+/g, '');
}

function getDobCompactVariants(dob: string): string[] {
  const cleaned = dob.trim();
  if (!cleaned) return [];
  const variants = new Set<string>();
  const compact = compactAlphaNum(cleaned);
  if (compact) variants.add(compact);

  const isoMatch = cleaned.match(/^(\d{4})[-/](\d{2})[-/](\d{2})$/);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    variants.add(`${y}${m}${d}`);
    variants.add(`${d}${m}${y}`);
    variants.add(`${m}${d}${y}`);
  }
  const frMatch = cleaned.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
  if (frMatch) {
    const [, d, m, y] = frMatch;
    variants.add(`${y}${m}${d}`);
    variants.add(`${d}${m}${y}`);
  }
  return Array.from(variants);
}

function matchesAllNameTokens(fileWords: string[], student: Student): boolean {
  const nomTokens = normalizeWords(student.nom).split(' ').filter(Boolean);
  const prenomTokens = normalizeWords(student.prenom).split(' ').filter(Boolean);
  const allTokens = [...nomTokens, ...prenomTokens];
  if (allTokens.length === 0) return false;
  return allTokens.every((t) => fileWords.includes(t));
}

function matchesDob(fileCompact: string, student: Student): boolean {
  if (!student.dateNaissance) return false;
  const variants = getDobCompactVariants(student.dateNaissance);
  return variants.some((v) => v.length >= 6 && fileCompact.includes(v));
}

function matchesMatricule(
  fileCompact: string,
  fileWords: string[],
  student: Student,
): 'exact' | 'contains' | null {
  const matCompact = compactAlphaNum(student.matricule);
  if (!matCompact) return null;
  if (fileCompact === matCompact) return 'exact';
  const matWords = normalizeWords(student.matricule).split(' ').filter(Boolean);
  if (
    matWords.length > 0 &&
    matWords.every((w) => fileWords.includes(w))
  ) {
    return 'contains';
  }
  if (matCompact.length >= 4 && fileCompact.includes(matCompact)) {
    return 'contains';
  }
  return null;
}

function matchesOtherIdentifier(fileCompact: string, fileDigits: string, student: Student): boolean {
  const idCompact = compactAlphaNum(student.id);
  if (idCompact.length >= 4 && fileCompact.includes(idCompact)) {
    return true;
  }
  const qrCompact = compactAlphaNum(student.qrCode);
  if (qrCompact.length >= 5 && fileCompact.includes(qrCompact)) {
    return true;
  }
  const phoneDigits = digitsOnly(student.telephoneParent || '');
  if (phoneDigits.length >= 6 && fileDigits.length >= 6) {
    const localPhone = phoneDigits.slice(-8);
    if (fileDigits.includes(phoneDigits) || (localPhone.length >= 7 && fileDigits.includes(localPhone))) {
      return true;
    }
  }
  return false;
}

export interface PhotoMatchResult {
  studentId: string | null;
  matchedBy: string;
}

export function matchFileNameToStudent(
  fileName: string,
  students: Student[],
  strategy: PhotoMatchStrategy,
): PhotoMatchResult {
  const baseName = stripExtension(fileName);
  const fileNorm = normalizeWords(baseName);
  const fileWords = fileNorm.split(' ').filter(Boolean);
  const fileCompact = compactAlphaNum(baseName);
  const fileDigits = digitsOnly(baseName);

  if (!fileCompact) {
    return {studentId: null, matchedBy: 'Non associé'};
  }

  const findByMatricule = (): PhotoMatchResult | null => {
    for (const s of students) {
      if (matchesMatricule(fileCompact, fileWords, s) === 'exact') {
        return {studentId: s.id, matchedBy: 'Matricule'};
      }
    }
    const partial = students.filter((s) => matchesMatricule(fileCompact, fileWords, s) === 'contains');
    if (partial.length === 1) {
      return {studentId: partial[0].id, matchedBy: 'Matricule'};
    }
    if (partial.length > 1) {
      partial.sort((a, b) => b.matricule.length - a.matricule.length);
      return {studentId: partial[0].id, matchedBy: 'Matricule'};
    }
    return null;
  };

  const findByNameAndDob = (): PhotoMatchResult | null => {
    const matches = students.filter(
      (s) => matchesAllNameTokens(fileWords, s) && matchesDob(fileCompact, s),
    );
    if (matches.length >= 1) {
      return {studentId: matches[0].id, matchedBy: 'Nom, Prénoms & Date naiss.'};
    }
    return null;
  };

  const findByName = (): PhotoMatchResult | null => {
    const matches = students.filter((s) => matchesAllNameTokens(fileWords, s));
    if (matches.length === 1) {
      return {studentId: matches[0].id, matchedBy: 'Nom & Prénoms'};
    }
    if (matches.length > 1) {
      // Disambiguate using DOB or matricule if multiple share exact same full name
      const withDob = matches.find((s) => matchesDob(fileCompact, s));
      if (withDob) {
        return {studentId: withDob.id, matchedBy: 'Nom, Prénoms & Date naiss.'};
      }
      const withMat = matches.find((s) => matchesMatricule(fileCompact, fileWords, s) !== null);
      if (withMat) {
        return {studentId: withMat.id, matchedBy: 'Matricule & Nom'};
      }
      return {studentId: matches[0].id, matchedBy: 'Nom & Prénoms (homonyme)'};
    }
    return null;
  };

  const findByIdentifier = (): PhotoMatchResult | null => {
    const matches = students.filter((s) => matchesOtherIdentifier(fileCompact, fileDigits, s));
    if (matches.length >= 1) {
      return {studentId: matches[0].id, matchedBy: 'Identifiant (Tél / QR / ID)'};
    }
    return null;
  };

  if (strategy === 'matricule') {
    return findByMatricule() || {studentId: null, matchedBy: 'Matricule non trouvé'};
  }
  if (strategy === 'name_dob') {
    return findByNameAndDob() || {studentId: null, matchedBy: 'Nom/Prénoms/Date naiss. non trouvé'};
  }
  if (strategy === 'name') {
    return findByName() || {studentId: null, matchedBy: 'Nom & Prénoms non trouvé'};
  }
  if (strategy === 'identifier') {
    return findByIdentifier() || {studentId: null, matchedBy: 'Identifiant non trouvé'};
  }

  // 'auto': try highest-precision criteria first
  return (
    findByMatricule() ||
    findByNameAndDob() ||
    findByIdentifier() ||
    findByName() || {studentId: null, matchedBy: 'Non associé'}
  );
}
