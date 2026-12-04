import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const [repository, base, ticket, model, publication, ...extra] = process.argv.slice(2);
const publish = publication === '--publish';
if (extra.length || (publication && !publish) ||
    !/^[A-Za-z0-9][\w-]*\/[A-Za-z0-9_][\w.-]*$/.test(repository ?? '') ||
    !/^[A-Z][A-Z0-9]*-\d+$/.test(ticket ?? '') || !base || base.startsWith('-') || !model) {
  console.error('Usage: node scripts/ticket-worker/run.mjs OWNER/REPO BASE LINEAR-ID PI-MODEL [--publish]');
  process.exit(2);
}

function capture(command, args, cwd) {
  return execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
}

function run(command, args, cwd) {
  execFileSync(command, args, { cwd, stdio: 'inherit' });
}

const branch = 'ticket-worker/' + ticket.toLowerCase();
const remote = 'https://github.com/' + repository + '.git';
const image = process.env.TICKET_WORKER_IMAGE || 'delivery-ticket-worker';
const root = path.resolve(process.env.TICKET_WORKER_STATE || '.ticket-worker');
const work = path.join(root, repository, ticket);
const checkout = path.join(work, 'repo');
const lock = work + '.lock';
const config = { repository, base, ticket, branch };
const configPath = path.join(work, 'job.json');
const bundlePath = path.join(work, 'checked.bundle');
let locked = false;

try {
  capture('git', ['check-ref-format', 'refs/heads/' + base]);
  if (!process.env.LINEAR_API_KEY) throw new Error('Set LINEAR_API_KEY to a read-only Linear API key.');
  const seconds = Number(process.env.TICKET_WORKER_TIMEOUT || 3600);
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 86400) {
    throw new Error('TICKET_WORKER_TIMEOUT must be a whole number of seconds from 1 to 86400.');
  }
  mkdirSync(path.dirname(work), { recursive: true, mode: 0o700 });
  mkdirSync(lock);
  locked = true;
  mkdirSync(work, { recursive: true, mode: 0o700 });
  if (!existsSync(configPath)) {
    if (existsSync(checkout)) throw new Error('Checkout exists with no job configuration. Inspect ' + work);
    run('git', ['clone', '--single-branch', '--branch', base, '--', remote, checkout]);
    run('git', ['switch', '-c', branch], checkout);
    appendFileSync(path.join(checkout, '.git', 'info', 'exclude'), '\n/.scaffold/\n');
    const baseline = capture('git', ['rev-parse', 'HEAD'], checkout);
    writeFileSync(configPath, JSON.stringify({ ...config, baseline }), { flag: 'wx' });
  }
  const { baseline, ...saved } = JSON.parse(readFileSync(configPath, 'utf8'));
  if (!isDeepStrictEqual(config, saved) || !/^[a-f0-9]{40}$/.test(baseline)) {
    throw new Error('Existing job configuration is incompatible. Inspect ' + work);
  }

  rmSync(path.join(work, 'result.json'), { force: true });
  const credentials = ['LINEAR_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENCODE_API_KEY']
    .filter(name => process.env[name]).flatMap(name => ['--env', name]);
  const user = process.getuid ? ['--user', process.getuid() + ':' + process.getgid()] : [];
  run('timeout', ['--foreground', '--kill-after=15s', seconds + 's', 'docker', 'run',
    '--rm', '--cidfile', path.join(lock, 'cid'), '--cap-drop=ALL', '--security-opt=no-new-privileges',
    '--pids-limit=512', ...user, '--env', 'HOME=/tmp', '--env', 'GIT_AUTHOR_NAME=Ticket Worker',
    '--env', 'GIT_AUTHOR_EMAIL=ticket-worker@users.noreply.github.com',
    '--env', 'GIT_COMMITTER_NAME=Ticket Worker', '--env', 'GIT_COMMITTER_EMAIL=ticket-worker@users.noreply.github.com',
    ...credentials, '--mount', 'type=bind,src=' + work + ',dst=/job',
    image, ticket, branch, baseline, model]);

  const result = JSON.parse(readFileSync(path.join(work, 'result.json'), 'utf8'));
  if (result.ticket !== ticket || result.branch !== branch || result.baseline !== baseline ||
      !['checked', 'verified'].includes(result.status) || !/^[a-f0-9]{40}$/.test(result.head) ||
      result.head === baseline) throw new Error('Invalid worker result.');

  // Publish through a supervisor-owned Git directory, using only the exported branch.
  const staging = mkdtempSync(path.join(tmpdir(), 'ticket-publish-'));
  try {
    run('git', ['init', '--bare', staging]);
    const ref = 'refs/heads/' + branch;
    run('git', ['fetch', '--no-tags', bundlePath, ref + ':' + ref], staging);
    if (capture('git', ['rev-parse', ref], staging) !== result.head) throw new Error('Bundle head mismatch.');
    run('git', ['merge-base', '--is-ancestor', baseline, result.head], staging);
    if (publish) {
      const prs = JSON.parse(capture('gh', ['pr', 'list', '--repo', repository,
        '--head', branch, '--base', base, '--state', 'all', '--json', 'url,headRefOid,isCrossRepository']))
        .filter(pr => !pr.isCrossRepository);
      if (prs.length) {
        if (prs.length !== 1 || prs[0].headRefOid !== result.head) {
          throw new Error('An existing PR uses this branch at a different head or has ambiguous history.');
        }
        console.log(prs[0].url);
      } else {
        const published = capture('git', ['ls-remote', '--refs', remote, ref], staging);
        if (published && published !== result.head + '\t' + ref) {
          throw new Error('The remote branch already exists at another commit.');
        }
        if (!published) {
          run('git', ['push', '--force-with-lease=' + ref + ':', remote, result.head + ':' + ref], staging);
        }
        run('gh', ['pr', 'create', '--repo', repository, '--head', branch, '--base', base,
          '--draft', '--title', ticket + ' delivery prototype',
          '--body', 'Refs ' + ticket + '\n\nScaffold validation: `' + result.status +
          '` at `' + result.head + '`. See the retained worker result for the check record.']);
      }
    }
    console.log('Result: ' + path.join(work, 'result.json'));
    console.log('Checked changes: ' + bundlePath);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  if (locked) {
    const cidPath = path.join(lock, 'cid');
    if (existsSync(cidPath)) {
      const cid = readFileSync(cidPath, 'utf8').trim();
      if (/^[a-f0-9]{64}$/.test(cid)) {
        try {
          execFileSync('docker', ['rm', '-f', cid], { stdio: 'ignore' });
        } catch { /* --rm already removed the container on normal exit. */ }
      }
    }
    rmSync(lock, { recursive: true, force: true });
  }
}
