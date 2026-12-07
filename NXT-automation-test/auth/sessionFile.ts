import * as fs from 'fs';
import * as path from 'path';
import type { BrowserContext } from '@playwright/test';

/**
 * The on-disk shape of a saved session, and the only code that reads or writes
 * one.
 *
 * Extracted from auth/sessionStore.ts and auth/customUserSessionStore.ts (which
 * keep their own key-specific save/load/clear) because a THIRD reader now exists:
 * auth/sessionRefresher.ts rewrites every session file every few minutes for the
 * whole run, from the runner process, while workers are reading them. That makes
 * the file format and the atomicity of its writes a shared concern rather than
 * an implementation detail of either store.
 */

type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>;

export interface StoredSessionFile {
  /** Present on role sessions (auth/sessionStore.ts). */
  userType?: string;
  /** Present on per-user sessions (auth/customUserSessionStore.ts). */
  email?: string;
  savedAt: number;
  expiresAt: number;
  state: StorageState;
}

export const SESSION_DIR = __dirname;

const SESSION_FILE_SUFFIX = '.session.json';

/** Every saved session file, role and per-user alike. */
export function listSessionFiles(): string[] {
  if (!fs.existsSync(SESSION_DIR)) return [];
  return fs
    .readdirSync(SESSION_DIR)
    .filter((name) => name.endsWith(SESSION_FILE_SUFFIX))
    .map((name) => path.join(SESSION_DIR, name));
}

/**
 * Reads a session file, or null if it is missing or unparseable.
 *
 * Deliberately NON-DESTRUCTIVE, unlike the callers that wrap it: a parse failure
 * used to delete the file, which was safe only while nothing else wrote to it.
 * With the refresher rewriting files under live readers, "unparseable" now has a
 * benign explanation, so deleting on sight would turn a transient into the loss
 * of a session every scenario in the worker depends on. writeSessionFile() makes
 * a torn read impossible in the first place; this is the belt to that braces.
 */
export function readSessionFile(file: string): StoredSessionFile | null {
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as StoredSessionFile;
    if (!parsed || typeof parsed.savedAt !== 'number' || !parsed.state) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Writes a session file ATOMICALLY — full content to a temp file in the same
 * directory, then a rename over the target.
 *
 * A plain writeFileSync truncates and then fills, so a worker reading during
 * that window gets valid JSON's worth of nothing and concludes the session is
 * corrupt. The rename swaps an inode: a reader sees either the whole old file or
 * the whole new one. The temp name carries the pid so two writers cannot collide
 * on the scratch path.
 *
 * ON WINDOWS THE RENAME ITSELF CAN FAIL (EPERM/EBUSY/EACCES) while another
 * process has the target open for reading — which, with the refresher rewriting
 * files that workers read, is a normal moment rather than a rare one. Found via
 * the wreckage: a `.session.json.<pid>.tmp` full of live tokens left in auth/
 * (and very nearly committed). So the rename is retried briefly — readers hold
 * the file for milliseconds — and on final failure the temp is DELETED: the
 * write is lost, which is safe (the target still has the previous coherent
 * state, and the next refresher tick re-writes anyway), whereas a leaked temp
 * is credential material nothing tracks or cleans up.
 */
export function writeSessionFile(file: string, data: StoredSessionFile): void {
  fs.mkdirSync(SESSION_DIR, { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(data, null, 2));
  try {
    const deadline = Date.now() + 2_000;
    for (;;) {
      try {
        fs.renameSync(temp, file);
        return;
      } catch (error) {
        if (Date.now() >= deadline) throw error;
        // Synchronous on purpose: callers are sync, and the whole wait is
        // bounded at 2s in the worst case. Atomics.wait needs a SharedArrayBuffer
        // and busy-waiting burns a core, so a tiny sleep via execSync is the
        // least-bad portable sync sleep — but a plain spin over Date.now() is
        // simpler and 50ms of it is negligible at this frequency (once per
        // session per 10 minutes).
        const until = Date.now() + 50;
        while (Date.now() < until) {
          /* brief spin before retrying the rename */
        }
      }
    }
  } finally {
    fs.rmSync(temp, { force: true });
  }
}
