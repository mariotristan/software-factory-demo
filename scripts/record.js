import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLlm } from '../server/llm.js';
import { runPipeline } from '../server/pipeline.js';

export const CANNED_REQUIREMENT =
  'Add a discount code endpoint: POST /orders/:id/discount with {"code": "SAVE10"} applies 10% off; unknown codes return 400.';

// Runs the real pipeline, auto-approves the gate, and returns the emitted events.
export async function recordRun({ llm, srcDir, requirement = CANNED_REQUIREMENT }) {
  const events = [];
  await runPipeline({
    llm,
    requirement,
    srcDir,
    emit: (e) => events.push(e),
    waitForApproval: async () => true,
  });
  if (events.at(-1)?.outcome !== 'deployed') {
    const reason = events.find((e) => e.type === 'error')?.message;
    throw new Error(`Run did not end deployed${reason ? `: ${reason}` : ''}`);
  }
  return events;
}

const here = path.dirname(fileURLToPath(import.meta.url));
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) {
    console.error('Set ANTHROPIC_API_KEY in your shell, then run this again.');
    process.exit(1);
  }
  const out = path.join(here, '../web/recordings/discount-code.json');
  try {
    const events = await recordRun({ llm: createLlm(key), srcDir: path.join(here, '../sample-app') });
    await writeFile(out, JSON.stringify(events, null, 1));
    console.log(`Saved ${events.length} events to ${out}`);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
