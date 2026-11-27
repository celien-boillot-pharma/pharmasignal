import { execSync } from 'node:child_process';

/** Removes the lists, scenarios and batches created by the e2e run (names « Test t… », « Sc t… »). */
export default function teardown() {
  execSync('pnpm --filter @pg/db db:clean-tests', { stdio: 'inherit', cwd: '../..' });
}
