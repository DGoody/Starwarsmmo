import { createPool } from '@swmmo/server';
export const databaseUrl =
  process.env.DATABASE_URL ?? 'postgres://swmmo:swmmo@localhost:5432/swmmo';
export const pool = () => createPool(databaseUrl);
