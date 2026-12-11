import { z } from 'zod';
import { runtimeFetch } from './runtime-fetch';
import { requestDeadline, waitForDelay } from './timing/cancellableWait';

const installResponse = z.object({
  success: z.literal(true),
  autoRestart: z.boolean().optional(),
  updateOwner: z.string().optional(),
  version: z.string().min(1).optional(),
});
const checkResponse = z.object({
  available: z.boolean(),
  currentVersion: z.string().optional(),
  error: z.string().optional(),
});
const errorResponse = z.object({ error: z.string(), code: z.string().optional(), currentVersion: z.string().optional() });
const npmPermissionResponse = errorResponse.extend({
  code: z.literal('UPDATE_NPM_PERMISSION_DENIED'),
  directory: z.string().min(1),
});

type UpdateTarget = { owner: 'electron'; version: string } | { owner: 'package-manager' };
type InstallResult =
  | { success: true; autoRestart: boolean; target: UpdateTarget }
  | { success: false; error?: string; unwritableDirectory?: string; refusedInContainer?: true };
type AppliedResult =
  | { status: 'applied' }
  | { status: 'timeout' }
  | { status: 'cancelled' }
  | { status: 'failed'; error: string }
  | { status: 'install-failed'; currentVersion?: string }
  | { status: 'unchanged'; currentVersion: string };
type PollFailure = { code: string | undefined } | { thrown: unknown };
const wasRefused = (failure: PollFailure) => 'thrown' in failure
  && !(failure.thrown instanceof DOMException && (failure.thrown.name === 'TimeoutError' || failure.thrown.name === 'AbortError'));
export const reportedUnreachable = (code: string) => (failure: PollFailure) => 'code' in failure && failure.code === code;

interface VerificationOptions {
  fetchUpdate?: typeof runtimeFetch;
  maxWaitMs?: number;
  intervalMs?: number;
  signal?: AbortSignal;
  wentDownWhen?: (failure: PollFailure) => boolean;
}

export async function installWebUpdate(fetchUpdate = runtimeFetch): Promise<InstallResult> {
  try {
    const response = await fetchUpdate('/api/openchamber/update-install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    const payload = await response.json();
    if (!response.ok) {
      const denied = npmPermissionResponse.safeParse(payload);
      if (denied.success) {
        return { success: false, error: denied.data.error, unwritableDirectory: denied.data.directory };
      }
      const error = errorResponse.safeParse(payload);
      if (error.success && error.data.code === 'CONTAINER_UPDATE_MANUAL') {
        return { success: false, error: error.data.error, refusedInContainer: true };
      }
      return { success: false, error: error.success ? error.data.error : undefined };
    }
    const parsed = installResponse.safeParse(payload);
    if (!parsed.success) return { success: false };
    const data = parsed.data;
    if (data.updateOwner === 'electron-updater') {
      if (!data.version) return { success: false };
      return { success: true, autoRestart: data.autoRestart !== false, target: { owner: 'electron', version: data.version } };
    }
    return { success: true, autoRestart: data.autoRestart !== false, target: { owner: 'package-manager' } };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : undefined };
  }
}

export async function waitForUpdateApplied(
  target: UpdateTarget,
  previousVersion?: string,
  { fetchUpdate = runtimeFetch, maxWaitMs = 10 * 60 * 1000, intervalMs = 2000, signal, wentDownWhen = wasRefused }: VerificationOptions = {},
): Promise<AppliedResult> {
  const deadline = Date.now() + maxWaitMs;
  let wentDown = false;
  while (Date.now() < deadline) {
    if (signal?.aborted) return { status: 'cancelled' };
    const request = requestDeadline(Math.max(1, Math.min(10_000, deadline - Date.now())), signal);
    try {
      const response = await fetchUpdate('/api/openchamber/update-check?appType=web&reportUsage=false&updateStatus=true', {
        method: 'GET', headers: { Accept: 'application/json' }, signal: request.signal,
      });
      if (signal?.aborted) return { status: 'cancelled' };
      if (response.ok) {
        const parsed = checkResponse.safeParse(await response.json());
        if (signal?.aborted) return { status: 'cancelled' };
        if (parsed.success && !parsed.data.error) {
          const data = parsed.data;
          const applied = target.owner === 'electron'
            ? data.currentVersion === target.version
            : data.available === false || (previousVersion !== undefined && data.currentVersion !== undefined && data.currentVersion !== previousVersion);
          if (applied) return { status: 'applied' };
          if (wentDown && data.currentVersion !== undefined && data.currentVersion === previousVersion) {
            return { status: 'unchanged', currentVersion: data.currentVersion };
          }
        }
      } else {
        const parsed = errorResponse.safeParse(await response.json().catch(() => null));
        if (signal?.aborted) return { status: 'cancelled' };
        if (wentDownWhen({ code: parsed.success ? parsed.data.code : undefined })) wentDown = true;
        if (parsed.success && (parsed.data.code === 'DESKTOP_UPDATE_RESTART_FAILED' || parsed.data.code === 'UPDATE_RESTART_FAILED')) {
          return { status: 'failed', error: parsed.data.error };
        }
        if (parsed.success && parsed.data.code === 'UPDATE_INSTALL_FAILED') {
          return { status: 'install-failed', currentVersion: parsed.data.currentVersion };
        }
        if (target.owner === 'package-manager' && (response.status === 401 || response.status === 403)) {
          const health = await fetchUpdate('/health', { headers: { Accept: 'application/json' }, signal: request.signal });
          if (signal?.aborted) return { status: 'cancelled' };
          if (health.ok) return { status: 'applied' };
        }
      }
    } catch (error) {
      if (signal?.aborted) return { status: 'cancelled' };
      if (wentDownWhen({ thrown: error })) wentDown = true;
    } finally {
      request.dispose();
    }
    const remaining = deadline - Date.now();
    if (remaining > 0 && !await waitForDelay(Math.min(intervalMs, remaining), signal)) return { status: 'cancelled' };
  }
  return { status: signal?.aborted ? 'cancelled' : 'timeout' };
}
