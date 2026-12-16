export interface Config {
  databaseUrl: string;
  port: number;
  /** Divides content travel times. 1 = as written; 60 = an hour passes in a minute. */
  timeScale: number;
  sessionTtlDays: number;
  /** Maintenance mode: commands are refused with 503, reads and health still work. */
  maintenance: boolean;
  /** Multiplies the chance of random ambushes (0 disables them: tests, tutorials). */
  riskScale: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    databaseUrl: env.DATABASE_URL ?? 'postgres://swmmo:swmmo@localhost:5432/swmmo',
    port: Number(env.PORT ?? 3000),
    timeScale: Number(env.TIME_SCALE ?? 1),
    sessionTtlDays: Number(env.SESSION_TTL_DAYS ?? 30),
    maintenance: env.MAINTENANCE === '1',
    riskScale: Number(env.RISK_SCALE ?? 1),
  };
}
