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
  characterId: number | null;
}

export async function authenticate(
  db: Db,
  token: string | undefined,
): Promise<AuthedAccount | null> {
  if (!token) return null;
  const r = await db.query<{ account_id: number; character_id: number | null }>(
    `SELECT s.account_id, c.id AS character_id FROM sessions s
       LEFT JOIN characters c ON c.account_id = s.account_id
      WHERE s.token_hash=$1 AND s.expires_at > now()`,
    [sha256(token)],
  );
  const row = r.rows[0];
  return row ? { accountId: row.account_id, characterId: row.character_id } : null;
}
