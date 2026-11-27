import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import {
  detectChromiumAvailability,
  isPlaceholderValue,
  resolveMigrationsFolder,
} from '@autoapply/core';

interface CheckResult {
  name: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..');

async function runDoctor(): Promise<void> {
  const checks: CheckResult[] = [];

  // 1. Node version check (>= 22)
  const major = Number(process.versions.node.split('.')[0]);
  if (major >= 22) {
    checks.push({
      name: 'Node.js version',
      status: 'pass',
      detail: `v${process.versions.node} (>= 22 required, 24 recommended)`,
    });
  } else {
    checks.push({
      name: 'Node.js version',
      status: 'fail',
      detail: `v${process.versions.node} detected — Node 22+ is required (run "nvm use 24")`,
    });
  }

  // 2. Native better-sqlite3 check
  try {
    const db = new Database(':memory:');
    const row = db.prepare('SELECT sqlite_version() AS version').get() as { version: string };
    db.close();
    checks.push({
      name: 'SQLite (better-sqlite3)',
      status: 'pass',
      detail: `Loaded cleanly (SQLite ${row.version})`,
    });
  } catch (err) {
    checks.push({
      name: 'SQLite (better-sqlite3)',
      status: 'fail',
      detail: `Failed to load native addon: ${err instanceof Error ? err.message : String(err)}. Run "npm rebuild better-sqlite3".`,
    });
  }

  // 3. Drizzle migrations folder check
  try {
    const migrationsDir = resolveMigrationsFolder();
    checks.push({
      name: 'Database migrations',
      status: 'pass',
      detail: migrationsDir,
    });
  } catch (err) {
    checks.push({
      name: 'Database migrations',
      status: 'fail',
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // 4. Writable data directory check
  const rawDataDir = (process.env.DATA_DIR ?? '').trim();
  const dataDir = rawDataDir
    ? path.isAbsolute(rawDataDir)
      ? rawDataDir
      : path.resolve(PROJECT_ROOT, rawDataDir)
    : path.resolve(PROJECT_ROOT, 'data');
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const probePath = path.join(dataDir, `.doctor-write-probe-${process.pid}`);
    fs.writeFileSync(probePath, 'ok', 'utf8');
    fs.unlinkSync(probePath);
    checks.push({
      name: 'Data directory',
      status: 'pass',
      detail: `Writable: ${dataDir}`,
    });
  } catch (err) {
    checks.push({
      name: 'Data directory',
      status: 'fail',
      detail: `Cannot write to ${dataDir}: ${err instanceof Error ? err.message : String(err)}`,
    });
  }

  // 5. Chromium availability check
  const chromium = await detectChromiumAvailability();
  if (chromium.available) {
    checks.push({
      name: 'Playwright Chromium',
      status: 'pass',
      detail: `Available via ${chromium.channel} (${chromium.executablePath})`,
    });
  } else {
    checks.push({
      name: 'Playwright Chromium',
      status: 'warn',
      detail:
        'Chromium not found. PDF rendering and automated form filling require it. Run: npx playwright install chromium',
    });
  }

  // 6. .env sanity check (NODE_ENV trap and placeholder values)
  const envFilePath = path.join(PROJECT_ROOT, '.env');
  const envWarnings: string[] = [];
  if (fs.existsSync(envFilePath)) {
    const rawEnv = fs.readFileSync(envFilePath, 'utf8');
    if (/^\s*NODE_ENV\s*=\s*["']?production["']?/m.test(rawEnv)) {
      envWarnings.push(
        '.env sets NODE_ENV=production (remove it unless deploying a built bundle; npm run dev overrides it via --dev)'
      );
    }
  }
  const placeholderVars = [
    'GEMINI_API_KEY',
    'GROQ_API_KEY',
    'APP_URL',
    'ADZUNA_APP_ID',
    'ADZUNA_APP_KEY',
    'JOOBLE_API_KEY',
  ].filter((name) => isPlaceholderValue(process.env[name]));

  if (placeholderVars.length > 0) {
    envWarnings.push(
      `Placeholder values detected in: ${placeholderVars.join(', ')} (ignored automatically; replace with real keys or remove)`
    );
  }

  if (envWarnings.length === 0) {
    checks.push({
      name: 'Environment (.env)',
      status: 'pass',
      detail: fs.existsSync(envFilePath) ? '.env looks healthy' : 'No .env file (using defaults + in-app vault)',
    });
  } else {
    checks.push({
      name: 'Environment (.env)',
      status: 'warn',
      detail: envWarnings.join(' | '),
    });
  }

  // Print report
  console.log('\nAutoApply Doctor Report');
  console.log('=======================');
  let failures = 0;
  let warnings = 0;
  for (const check of checks) {
    const badge =
      check.status === 'pass' ? '[OK]  ' : check.status === 'warn' ? '[WARN]' : '[FAIL]';
    console.log(`${badge} ${check.name}: ${check.detail}`);
    if (check.status === 'fail') failures += 1;
    if (check.status === 'warn') warnings += 1;
  }
  console.log(`\nSummary: ${checks.length - failures - warnings} ok, ${warnings} warning(s), ${failures} failure(s).\n`);

  if (failures > 0) {
    process.exit(1);
  }
}

runDoctor().catch((err) => {
  console.error('Doctor failed unexpectedly:', err);
  process.exit(1);
});
