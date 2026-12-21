import { readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { validateSettings, toConfig } from '../web/settings.js';
import { findSecrets } from '../web/export.js';
import { DEFAULT_POLICY } from '../web/policy.js';

export { DEFAULT_POLICY };

const intIn = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;

// Checks a config object and returns the full policy (defaults filled in). Throws a clear message on anything wrong.
export function validatePolicy(cfg) {
  if (cfg === null || typeof cfg !== 'object' || Array.isArray(cfg)) throw new Error('factory.config.json must be a JSON object.');
  const known = Object.keys(DEFAULT_POLICY);
  cfg = { ...cfg };
  delete cfg.agents; // the agents block is checked by loadSettings
  for (const key of Object.keys(cfg)) if (!known.includes(key)) throw new Error(`"${key}" is not a known setting. Known settings: ${known.join(', ')}.`);
  const p = { ...DEFAULT_POLICY, ...cfg };
  if (!intIn(p.maxFixes, 0, 5)) throw new Error('maxFixes must be a whole number from 0 to 5.');
  if (!['high', 'medium'].includes(p.securityBlocksOn)) throw new Error('securityBlocksOn must be "high" or "medium".');
  if (![1, 2, 'auto'].includes(p.approvals)) throw new Error('approvals must be 1, 2 or "auto".');
  if (!intIn(p.maxParallel, 1, 4)) throw new Error('maxParallel must be a whole number from 1 to 4.');
  return p;
}

// Reads the optional config file. A missing file means the defaults; a broken one stops the server at startup.
export function loadPolicy(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (err) {
    if (err.code === 'ENOENT') return { ...DEFAULT_POLICY };
    throw err;
  }
  let cfg;
  try { cfg = JSON.parse(text); } catch { throw new Error('factory.config.json is not valid JSON.'); }
  return validatePolicy(cfg);
}

// The rules and the per-agent settings together. A broken file stops the server with the first problem named.
export function loadSettings(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (err) {
    if (err.code === 'ENOENT') return validateSettings({}).settings;
    throw err;
  }
  let cfg;
  try { cfg = JSON.parse(text); } catch { throw new Error('factory.config.json is not valid JSON.'); }
  const { settings, errors } = validateSettings(cfg);
  if (errors.length) throw new Error(errors[0].message);
  return settings;
}

// Writes the config file in one step: a temp file next to it, then a rename, so a failure leaves the old file as it was.
// Refuses text that looks like a key or a home folder path, as saving a run does.
export function writeSettings(file, settings) {
  const text = `${JSON.stringify(toConfig(settings), null, 2)}\n`;
  const found = findSecrets(text);
  if (found.length) throw new Error(`The settings contain ${found[0]}, so they were not saved.`);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, text, { flag: 'wx' });
    renameSync(tmp, file);
  } catch (err) {
    try { unlinkSync(tmp); } catch { /* nothing to clean up */ }
    throw err;
  }
}
