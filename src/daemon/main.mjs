import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';

function integerSetting(name, fallback, max) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new Error(`${name} must be an integer between 1 and ${max}`);
  }
  return value;
}

function openQueue(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      feature TEXT NOT NULL,
      checkout TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'queued'
        CHECK (state IN ('queued', 'running', 'retry', 'blocked', 'done')),
      attempts INTEGER NOT NULL DEFAULT 0,
      available_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      detail TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_open_job_per_checkout
      ON jobs(checkout) WHERE state <> 'done';
  `);
  return db;
}

function runWorker(worker, job, timeoutMs) {
  return new Promise(resolve => {
    const child = spawn(worker, [job.feature, job.id], {
      cwd: job.checkout,
      detached: true,
      stdio: ['ignore', 'inherit', 'inherit'],
    });

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch (error) {
        if (error.code !== 'ESRCH') console.error(error.message);
      }
    }, timeoutMs);

    child.once('error', error => {
      clearTimeout(timer);
      resolve({ detail: `Worker spawn failed: ${error.message}` });
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (timedOut) {
        resolve({ detail: 'Worker timed out. Check the checkout and worker before requeueing.' });
      } else {
        resolve({ code, detail: signal ? `Worker stopped by ${signal}` : `Worker exited ${code}` });
      }
    });
  });
}

async function runQueue(db, once) {
  const worker = process.env.DELIVERY_WORKER;
  if (!worker || !isAbsolute(worker)) {
    throw new Error('DELIVERY_WORKER must be the absolute path to a worker executable');
  }
  const maxAttempts = integerSetting('DELIVERY_MAX_ATTEMPTS', 3, 20);
  const timeoutMs = integerSetting('DELIVERY_WORKER_TIMEOUT_MS', 3_600_000, 86_400_000);
  const pollMs = integerSetting('DELIVERY_POLL_MS', 2000, 60_000);
  const stop = new AbortController();
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => stop.abort());
  }

  db.prepare(`
    UPDATE jobs SET state = 'blocked', updated_at = ?,
      detail = 'Daemon interrupted during dispatch. Check the worker and checkout before requeueing.'
    WHERE state = 'running'
  `).run(Date.now());

  const claim = db.prepare(`
    UPDATE jobs SET state = 'running', attempts = attempts + 1, updated_at = ?
    WHERE id = (
      SELECT id FROM jobs WHERE state IN ('queued', 'retry') AND available_at <= ?
      ORDER BY available_at, rowid LIMIT 1
    )
    RETURNING *
  `);
  const finish = db.prepare(`
    UPDATE jobs SET state = ?, detail = ?, available_at = ?, updated_at = ? WHERE id = ?
  `);

  while (!stop.signal.aborted) {
    const now = Date.now();
    const job = claim.get(now, now);
    if (job) {
      console.log(`Starting ${job.id} (${job.feature}), attempt ${job.attempts}`);
      const result = await runWorker(worker, job, timeoutMs);
      let state = 'blocked';
      let availableAt = Date.now();
      if (result.code === 0) {
        state = 'done';
      } else if (result.code === 75 && job.attempts < maxAttempts) {
        state = 'retry';
        availableAt += Math.min(60_000 * 2 ** (job.attempts - 1), 3_600_000);
      }
      finish.run(state, result.detail, availableAt, Date.now(), job.id);
      console.log(`${job.id} ${state}: ${result.detail}`);
    }
    if (once) break;
    if (!job && !stop.signal.aborted) {
      await sleep(pollMs, undefined, { signal: stop.signal }).catch(error => {
        if (!stop.signal.aborted) throw error;
      });
    }
  }
}

async function main([command, ...args]) {
  const db = openQueue(process.env.DELIVERY_QUEUE_DB);
  try {
    if (command === 'submit' && args.length === 2) {
      const [feature, directory] = args;
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(feature)) {
        throw new Error('Invalid Scaffold feature ID');
      }
      const checkout = realpathSync(directory);
      if (!statSync(checkout).isDirectory()) throw new Error('Checkout must be a directory');
      const id = randomUUID();
      const now = Date.now();
      db.prepare('INSERT INTO jobs (id, feature, checkout, available_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run(id, feature, checkout, now, now);
      console.log(id);
    } else if (command === 'status' && args.length <= 1) {
      const rows = args.length
        ? db.prepare('SELECT * FROM jobs WHERE id = ?').all(args[0])
        : db.prepare('SELECT * FROM jobs ORDER BY rowid').all();
      console.log(JSON.stringify(rows, null, 2));
    } else if (command === 'requeue' && args.length === 1) {
      const now = Date.now();
      const result = db.prepare(`
        UPDATE jobs SET state = 'queued', attempts = 0, available_at = ?, updated_at = ?, detail = NULL
        WHERE id = ? AND state = 'blocked'
      `).run(now, now, args[0]);
      if (!result.changes) throw new Error('Requeue requires a blocked job ID');
    } else if (command === 'run' && (args.length === 0 || (args.length === 1 && args[0] === '--once'))) {
      await runQueue(db, args.length === 1);
    } else {
      throw new Error('Usage: delivery-daemon submit FEATURE CHECKOUT | status [JOB_ID] | requeue JOB_ID | run [--once]');
    }
  } finally {
    db.close();
  }
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
