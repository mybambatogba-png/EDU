import crypto from 'node:crypto';
import type {NextFunction, Request, Response} from 'express';
import type {AuthRole, AuthStatusResponse} from '../types.ts';
import {loadDb, saveDb} from './store.ts';

const SESSION_SECRET = process.env.SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

interface TokenPayload {
  role: AuthRole;
  exp: number;
  nonce: string;
}

export interface AuthenticatedRequest extends Request {
  authRole?: AuthRole;
}

function getEnvPasscode(role: AuthRole): string {
  const raw = role === 'admin' ? process.env.ADMIN_PASSCODE : process.env.DEV_ACCESS_CODE;
  const val = (raw || '').trim();
  if (!val || /^MY_/i.test(val) || val === 'undefined' || val === 'null') {
    return '';
  }
  return val;
}

export function hashPasscode(passcode: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyScryptHash(passcode: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, hexHash] = parts;
  if (!salt || !hexHash) return false;
  try {
    const expected = Buffer.from(hexHash, 'hex');
    const actual = crypto.scryptSync(passcode, salt, 64);
    if (expected.length !== actual.length) return false;
    return crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

function timingSafeCompareStrings(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(a).digest();
  const digestB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

export function getAuthStatus(): AuthStatusResponse {
  const db = loadDb();
  const adminEnv = getEnvPasscode('admin');
  const devEnv = getEnvPasscode('dev');
  return {
    adminConfigured: Boolean(adminEnv || db.auth.adminHash),
    devConfigured: Boolean(devEnv || db.auth.devHash),
    adminFromEnv: Boolean(adminEnv),
    devFromEnv: Boolean(devEnv),
  };
}

export function issueAuthToken(role: AuthRole): {token: string; expiresAt: number} {
  const expiresAt = Date.now() + TOKEN_TTL_MS;
  const payload: TokenPayload = {
    role,
    exp: expiresAt,
    nonce: crypto.randomBytes(8).toString('hex'),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payloadB64).digest('base64url');
  return {token: `${payloadB64}.${sig}`, expiresAt};
}

export function verifyAuthToken(token: string): TokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sig] = parts;
  if (!payloadB64 || !sig) return null;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(payloadB64).digest('base64url');
  if (!timingSafeCompareStrings(sig, expectedSig)) {
    return null;
  }
  try {
    const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as TokenPayload;
    if (!decoded || (decoded.role !== 'admin' && decoded.role !== 'dev')) return null;
    if (typeof decoded.exp !== 'number' || decoded.exp < Date.now()) return null;
    return decoded;
  } catch {
    return null;
  }
}

export function claimFirstRunPasscode(role: AuthRole, passcode: string): {ok: boolean; error?: string} {
  const trimmed = passcode.trim();
  if (trimmed.length < 4) {
    return {ok: false, error: 'Le code doit contenir au moins 4 caractères.'};
  }
  const envPass = getEnvPasscode(role);
  if (envPass) {
    return {ok: false, error: 'Un code est déjà configuré dans les variables d’environnement.'};
  }
  const db = loadDb();
  const existingHash = role === 'admin' ? db.auth.adminHash : db.auth.devHash;
  if (existingHash) {
    return {ok: false, error: 'Ce code d’accès est déjà initialisé.'};
  }
  const hashed = hashPasscode(trimmed);
  if (role === 'admin') {
    db.auth.adminHash = hashed;
  } else {
    db.auth.devHash = hashed;
  }
  saveDb(db);
  return {ok: true};
}

export function verifyRolePasscode(role: AuthRole, passcode: string): boolean {
  const envPass = getEnvPasscode(role);
  if (envPass) {
    return timingSafeCompareStrings(passcode, envPass);
  }
  const db = loadDb();
  const storedHash = role === 'admin' ? db.auth.adminHash : db.auth.devHash;
  if (!storedHash) return false;
  return verifyScryptHash(passcode, storedHash);
}

export function updateRolePasscode(role: AuthRole, newPasscode: string): {ok: boolean; error?: string} {
  const envPass = getEnvPasscode(role);
  if (envPass) {
    return {
      ok: false,
      error: 'Ce code est verrouillé par la variable d’environnement du serveur (Settings → Secrets).',
    };
  }
  const trimmed = newPasscode.trim();
  if (trimmed.length < 4) {
    return {ok: false, error: 'Le nouveau code doit contenir au moins 4 caractères.'};
  }
  const db = loadDb();
  const hashed = hashPasscode(trimmed);
  if (role === 'admin') {
    db.auth.adminHash = hashed;
  } else {
    db.auth.devHash = hashed;
  }
  saveDb(db);
  return {ok: true};
}

export function requireRole(allowedRoles: AuthRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      res.status(401).json({error: 'Authentification requise.'});
      return;
    }
    const payload = verifyAuthToken(token);
    if (!payload) {
      res.status(401).json({error: 'Session expirée ou invalide. Veuillez vous reconnecter.'});
      return;
    }
    if (!allowedRoles.includes(payload.role)) {
      res.status(403).json({error: 'Accès non autorisé pour ce profil.'});
      return;
    }
    req.authRole = payload.role;
    next();
  };
}
