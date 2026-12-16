import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Db } from './db';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 32);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, saltHex, keyHex] = stored.split('$');
  if (scheme !== 'scrypt' || !saltHex || !keyHex) return false;
  const key = await scrypt(password, Buffer.from(saltHex, 'hex'), 32);
  const expected = Buffer.from(keyHex, 'hex');
  return key.length === expected.length && timingSafeEqual(key, expected);
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export async function createSession(db: Db, accountId: number, ttlDays: number): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db.query(
    `INSERT INTO sessions (token_hash, account_id, expires_at) VALUES ($1,$2, now() + ($3 || ' days')::interval)`,
    [sha256(token), accountId, String(ttlDays)],
  );
  return token;
}

export interface AuthedAccount {
  accountId: number;
  /** The selected character (header `x-character-id`, else the account's oldest), or null if none. */
  characterId: number | null;
  characterIds: number[];
}

export const MAX_CHARACTERS_PER_ACCOUNT = 3;

export async function authenticate(
  db: Db,
  token: string | undefined,
  wantedCharacterId?: number | null,
): Promise<AuthedAccount | null> {
  if (!token) return null;
  const r = await db.query<{ account_id: number }>(
    'SELECT account_id FROM sessions WHERE token_hash=$1 AND expires_at > now()',
    [sha256(token)],
  );
  const row = r.rows[0];
  if (!row) return null;
  const chars = await db.query<{ id: number }>(
    'SELECT id FROM characters WHERE account_id=$1 ORDER BY id',
    [row.account_id],
  );
  const characterIds = chars.rows.map((c) => c.id);
  const characterId =
    wantedCharacterId && characterIds.includes(wantedCharacterId)
      ? wantedCharacterId
      : (characterIds[0] ?? null);
  return { accountId: row.account_id, characterId, characterIds };
}

/** Audit trail stores a salted hash of the IP, never the address itself. */
export const hashIp = (ip: string, salt = process.env.IP_HASH_SALT ?? 'swmmo-dev-salt') =>
  createHash('sha256').update(`${salt}:${ip}`).digest('hex').slice(0, 24);
