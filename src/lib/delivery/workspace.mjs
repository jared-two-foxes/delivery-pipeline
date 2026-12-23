import { monitorTrackedInputs } from '../git/monitor.mjs';
import { snapshot } from '../git/snapshot.mjs';
import { git } from '../git/tree.mjs';

// Keep the monitor alive through the last asynchronous ledger and workspace reads.
export async function verifyWorkspace(repository, branch, head, verify) {
  const monitor = monitorTrackedInputs(repository);
  try {
    const { before, result } = await verify();
    const after = await snapshot(repository);
    monitor.assert();
    if (!after.clean || after.bookkeepingVisible || after.digest !== before.digest ||
        after.tree !== before.tree || after.head !== head ||
        git(repository, ['rev-parse', 'HEAD']) !== head ||
        git(repository, ['symbolic-ref', '--quiet', '--short', 'HEAD']) !== branch)
      throw new Error('Delivery changed during verification');
    return result;
  } finally {
    monitor.close();
  }
}
