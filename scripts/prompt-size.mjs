// Count only entry points. References are opened separately when a skill needs them.
import { readdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const base = process.argv[2];
const entries = ['pi/delivery-prompt/delivery-rules.md', ...readdirSync(new URL('../skills/', import.meta.url),
  { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => 'skills/' + entry.name + '/SKILL.md').sort()];
const count = text => text.match(/\S+/g)?.length ?? 0;
const previous = new Map();
if (base) {
  const paths = execFileSync('git', ['ls-tree', '-r', '--name-only', '--end-of-options', base, '--', 'skills', 'pi/delivery-prompt'],
    { cwd, encoding: 'utf8' });
  for (const path of paths.split('\n').filter(p => /^skills\/[^/]+\/SKILL\.md$/.test(p) || p === entries[0]))
    previous.set(path, count(execFileSync('git', ['show', '--end-of-options', base + ':' + path], { cwd, encoding: 'utf8' })));
}

console.log('### Prompt entry points (words)\n');
console.log('| File | Current | Change |\n| --- | ---: | ---: |');
for (const path of new Set([...entries, ...previous.keys()])) {
  const words = entries.includes(path) ? count(readFileSync(new URL('../' + path, import.meta.url), 'utf8')) : 0;
  const delta = words - (previous.get(path) ?? 0);
  console.log('| ' + path + ' | ' + words + ' | ' + (base ? (delta > 0 ? '+' : '') + delta : '—') + ' |');
}
