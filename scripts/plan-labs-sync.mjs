import { parseArgs } from 'node:util';
import { readJson, inventory } from './labs/files.mjs';
import { planSync } from './labs/sync-plan.mjs';

// Deliberately no credentials, network, apply flag or filesystem writes.
try {
  const { values } = parseArgs({ options: {
    remote: { type: 'string' }, receipt: { type: 'string', default: 'docs/labs/sync-manifest.json' },
  } });
  if (!values.remote) throw new Error('Usage: npm run labs:plan -- --remote out/labs/drive-snapshot.json [--receipt path]');
  const report = planSync({ receipt: readJson(values.receipt), snapshot: readJson(values.remote), local: inventory(process.cwd()) });
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.reviewRequired ? 2 : 0;
} catch (error) {
  console.error(`[labs:plan] ${error.message}`);
  process.exitCode = 1;
}
