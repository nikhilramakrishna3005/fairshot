import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { request } from '@playwright/test';
import { USERS, basicAuth } from './support/data.ts';

const SQL = fileURLToPath(new URL('../../scripts/sql/visa-test-admin.sql', import.meta.url));

/**
 * Visa specs schedule their own appointment slots through the admin API, which needs an admin
 * assigned to the VISA theaters. That admin is provisioned here, only in the isolated E2E
 * database: the SQL itself refuses any database other than the expected throwaway one.
 */
export default async function globalSetup() {
  const container = process.env.E2E_POSTGRES_CONTAINER ?? 'fairshot-e2e-postgres-1';
  const database = process.env.E2E_DATABASE ?? 'fairshot_e2e';
  execFileSync(
    'docker',
    ['exec', '-i', container, 'sh', '-c', `psql -X -q -U "$POSTGRES_USER" -d "${database}" -v expected_db="${database}"`],
    { input: readFileSync(SQL), stdio: ['pipe', 'ignore', 'inherit'] },
  );

  const baseURL = process.env.E2E_BASE_URL ?? 'http://localhost:3200';
  const api = await request.newContext({ baseURL });
  const response = await api.get('/api/admin/theaters', { headers: basicAuth(USERS.visaAdmin) });
  if (response.status() !== 200) {
    throw new Error(`${USERS.visaAdmin.username} cannot reach the admin API at ${baseURL} (HTTP ${response.status()})`);
  }
  const theaters = (await response.json()) as unknown[];
  if (theaters.length === 0) throw new Error(`${USERS.visaAdmin.username} has no VISA theaters; is the visa seeder enabled?`);
  await api.dispose();
}
