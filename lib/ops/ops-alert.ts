import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * One throttled alert path for the ingestion jobs: a macOS notification plus a Pulse operations
 * "fail" receipt, at most once per `intervalMs` per key, so a failure that repeats every tick pages
 * once rather than every five minutes. Same reporter as lib/semantic/outage-alert.ts and the
 * storage guard. Never throws: alerting must not mask the failure it reports.
 *
 * Added 2026-12-08 after three silent failures: track-due spent ~8K units/day for zero snapshots,
 * the RSS poller took 403s from every feed for hours, and Qdrant was down, each into a log
 * nobody read.
 */
export const DEFAULT_ALERT_INTERVAL_MS = 6 * 60 * 60_000;

export interface OpsAlert {
  /** Throttle key, also the state file name. [a-z0-9-] only. */
  key: string;
  title: string;
  message: string;
  /** Pulse operations job identity. */
  jobId: string;
  jobName: string;
  schedule: string;
  intervalMs?: number;
}

export interface OpsAlertDeps {
  stateDir: string;
  now: () => Date;
  notify: (title: string, message: string) => void;
  pulse: (alert: OpsAlert) => void;
}

export function alertDue(lastAlertAt: Date | null, now: Date, intervalMs = DEFAULT_ALERT_INTERVAL_MS): boolean {
  return lastAlertAt === null || Number.isNaN(lastAlertAt.getTime()) || now.getTime() - lastAlertAt.getTime() >= intervalMs;
}

function statePath(dir: string, key: string): string {
  return path.join(dir, `${key.replace(/[^a-z0-9-]/gi, '_')}.last`);
}

/** Returns true when an alert was sent. */
export function raiseOpsAlert(alert: OpsAlert, deps: OpsAlertDeps = defaultOpsAlertDeps()): boolean {
  try {
    const now = deps.now();
    const file = statePath(deps.stateDir, alert.key);
    let last: Date | null = null;
    try { last = new Date(fs.readFileSync(file, 'utf8').trim()); } catch { /* never alerted */ }
    if (!alertDue(last, now, alert.intervalMs)) return false;
    deps.notify(alert.title, alert.message);
    deps.pulse(alert);
    fs.mkdirSync(deps.stateDir, { recursive: true });
    fs.writeFileSync(file, now.toISOString());
    return true;
  } catch (error) {
    console.error(`ops alert ${alert.key} failed: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

/** Forget a key's throttle once the condition clears, so the next occurrence pages at once. */
export function clearOpsAlert(key: string, deps: Pick<OpsAlertDeps, 'stateDir'> = defaultOpsAlertDeps()): void {
  try { fs.rmSync(statePath(deps.stateDir, key), { force: true }); } catch { /* best effort */ }
}

function macNotify(title: string, message: string): void {
  if (process.platform !== 'darwin' || process.env.OPS_ALERT_SILENT === '1') return;
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').slice(0, 240);
  spawnSync('osascript', ['-e', `display notification "${esc(message)}" with title "${esc(title)}" sound name "Basso"`]);
}

function pulseFail(alert: OpsAlert): void {
  if (process.env.OPS_ALERT_SILENT === '1') return;
  const reporter = path.join(os.homedir(), '.local', 'bin', 'report-pulse-operation');
  if (!fs.existsSync(reporter)) return;
  if (!process.env.PULSE_OPERATIONS_TOKEN_FILE && !process.env.PULSE_OPERATIONS_TOKEN) return;
  spawnSync(reporter, ['report', '--job-id', alert.jobId, '--name', alert.jobName, '--kind', 'launchd',
    '--schedule', alert.schedule, '--status', 'fail', '--summary', alert.message.slice(0, 900),
    '--project-ref', 'video-scripter'], { encoding: 'utf8' });
}

export function defaultOpsAlertDeps(): OpsAlertDeps {
  return {
    stateDir: process.env.OPS_ALERT_STATE_DIR ?? path.join(process.cwd(), 'logs', 'alerts'),
    now: () => new Date(),
    notify: macNotify,
    pulse: pulseFail,
  };
}
