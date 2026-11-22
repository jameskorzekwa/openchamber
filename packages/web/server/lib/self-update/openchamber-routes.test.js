import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn as spawnProcess } from 'node:child_process';
import { once } from 'node:events';
import express from 'express';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';

import { registerOpenChamberRoutes } from './openchamber-routes.js';
import { readUpdateShells } from './shells.js';
const fetchRegistryMetadata = vi.fn();
let requiredOpenCodeVersion = null;
const checkForUpdates = vi.fn();
const spawnSync = vi.fn();
const spawn = vi.fn(() => ({ pid: 4321, unref: vi.fn() }));
const rollbackService = vi.fn();
const applyService = vi.fn();
const rollbackState = { servicePath: '/tmp/openchamber.service', originalService: 'c2VydmljZQ==', serviceMode: 0o600 };
const migrateSystemdServiceToManagedLauncher = vi.fn(() => ({ apply: applyService, rollback: rollbackService, rollbackState }));
const writeRestartTransaction = vi.fn(async () => {});
const activateRestartTransaction = vi.fn(async () => {});
const cancelRestartTransaction = vi.fn(async () => true);

function createInstaller() {
  let status = {
    schemaVersion: 1,
    state: 'installed',
    currentVersion: '1.0.0',
    targetVersion: null,
    previousVersion: null,
    error: null,
    updatedAt: '2026-08-26T00:00:00.000Z',
  };
  return {
    getStatus: vi.fn(() => status),
    isInstalling: vi.fn(() => status.state === 'downloading' || status.state === 'installing' || status.state === 'restarting'),
    noteAvailable: vi.fn((info) => {
      status = { ...status, state: 'available', targetVersion: info.version };
    }),
    checkForUpdate: vi.fn(async () => {
      const info = await checkForUpdates();
      status = { ...status, state: 'available', targetVersion: info.version };
      return { ...info, channel: 'j2k', channelRepository: 'jameskorzekwa/openchamber' };
    }),
    beginInstall: vi.fn(async ({ targetVersion, prepareRestart, handoffRestart, cancelRestart }) => {
      const context = {
        installRoot: '/tmp/openchamber-install',
        statusPath: '/tmp/openchamber-install/update-status.json',
        targetVersion,
        targetRevision: '2'.repeat(40),
        targetDirectory: '/tmp/openchamber-install/releases/2.0.0',
        previousVersion: '1.0.0',
        previousRevision: '1'.repeat(40),
        previousDirectory: '/tmp/openchamber-install/archives/1.0.0',
      };
      const restartPreparation = await prepareRestart(context);
      status = { ...status, state: 'restarting', targetVersion };
      const completion = handoffRestart({ ...context, restartPreparation }).catch(async (error) => {
        status = { ...status, state: 'rollback', error: error.message };
        await cancelRestart({ restartPreparation, error });
        throw error;
      });
      return { completion };
    }),
  };
}

function createApp({ environment = {}, storedOptions = {}, installer = createInstaller(), platform = 'linux', survivingTransaction = null, canonicalManagedInstallRoot = null, desktopUpdater, selfUpdate, openCodeVersion = '2.2.6', isHubCaller = async () => false, readShells = vi.fn(async () => 'idle') } = {}) {
  const app = express();
  const processMock = {
    env: environment,
    platform,
    pid: 1234,
    execPath: process.execPath,
    kill: vi.fn(),
  };
  const dependencies = {
    fs: {
      existsSync: vi.fn(() => false),
      promises: {
        realpath: vi.fn(async (filePath) => canonicalManagedInstallRoot || filePath),
        readFile: vi.fn(async (filePath) => {
          if (String(filePath).endsWith('restart-transaction.json')) {
            if (survivingTransaction) return JSON.stringify(survivingTransaction);
            throw Object.assign(new Error('missing'), { code: 'ENOENT' });
          }
          return JSON.stringify({ launchMode: 'foreground', port: 7897, ...storedOptions });
        }),
        rm: vi.fn(async () => {}),
      },
    },
    os,
    path,
    cliEntry: '/opt/openchamber/bin/cli.js',
    process: processMock,
    server: { address: () => ({ port: 7897 }) },
    serverStartedAt: '2026-08-26T00:00:00.000Z',
    __dirname: '/opt/openchamber/server',
    openchamberDataDir: '/tmp/openchamber',
    openchamberVersion: '1.0.0',
    readUpdateShells: readShells,
    modelsDevApiUrl: 'https://models.example.test',
    modelsMetadataCacheTtl: 0,
    readSettingsFromDiskMigrated: vi.fn(),
    fetchFreeZenModels: vi.fn(),
    getCachedZenModels: vi.fn(),
    desktopUpdater,
    getOpenCodeCompatibility: vi.fn(async () => ({ version: openCodeVersion })),
    isHubCaller,
    selfUpdate,
    createValidatedReleaseInstaller: vi.fn(() => installer),
    checkForUpdates,
    spawnSync,
    spawn,
    migrateSystemdServiceToManagedLauncher,
    writeRestartTransaction,
    activateRestartTransaction,
    cancelRestartTransaction,
  };
  registerOpenChamberRoutes(app, dependencies);
  return { app, dependencies, installer };
}

beforeEach(() => {
  requiredOpenCodeVersion = null;
  fetchRegistryMetadata.mockImplementation(async () => Response.json({
    engines: requiredOpenCodeVersion ? { opencode: `>=${requiredOpenCodeVersion}` } : {},
  }));
  vi.stubGlobal('fetch', fetchRegistryMetadata);
  checkForUpdates.mockResolvedValue({ available: true, version: '2.0.0', currentVersion: '1.0.0' });
  spawnSync.mockReturnValue({ status: 0, stdout: '', stderr: '' });
  migrateSystemdServiceToManagedLauncher.mockReturnValue({ apply: applyService, rollback: rollbackService, rollbackState });
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('OpenChamber update requested by a paired hub', () => {
  const isHubCaller = async (req) => req.headers.authorization === 'Bearer oc_client_hub';

  it('does not report usage for a remote non-web check', async () => {
    const { app } = createApp({ isHubCaller });
    await request(app).get('/api/openchamber/update-check?appType=desktop-electron&reportUsage=true')
      .set('Authorization', 'Bearer oc_client_hub').expect(200);
    expect(checkForUpdates).toHaveBeenLastCalledWith(expect.objectContaining({ reportUsage: false }));
    await request(app).get('/api/openchamber/update-check?appType=desktop-electron&reportUsage=true').expect(200);
    expect(checkForUpdates).toHaveBeenLastCalledWith(expect.objectContaining({ reportUsage: true }));
  });

  it('refuses remote checks and installs in enterprise mode while local checks remain available', async () => {
    vi.stubEnv('OPENCHAMBER_ENTERPRISE_MODE', '1');
    const { app, installer } = createApp({ isHubCaller });
    for (const call of [
      request(app).get('/api/openchamber/update-check?appType=web'),
      request(app).post('/api/openchamber/update-install'),
    ]) {
      const answer = await call.set('Authorization', 'Bearer oc_client_hub').expect(403);
      expect(answer.body.code).toBe('enterprise_mode');
    }
    expect(installer.checkForUpdate).not.toHaveBeenCalled();
    expect(installer.beginInstall).not.toHaveBeenCalled();
    await request(app).get('/api/openchamber/update-check?appType=web').expect(200);
  });
});

describe('OpenChamber desktop host update route', () => {
  it('reports a restart rejection until the user retries installation', async () => {
    const desktopUpdater = {
      check: vi.fn(async () => ({ available: true, currentVersion: '1.17.0', version: '1.17.1' })),
      install: vi.fn(async () => ({ available: true, version: '1.17.1' })),
      restart: vi.fn().mockRejectedValueOnce(new Error('Signature rejected')).mockResolvedValue(undefined),
    };
    const { app, installer } = createApp({ environment: { OPENCHAMBER_RUNTIME: 'desktop' }, desktopUpdater });
    const logError = vi.spyOn(console, 'error').mockImplementation(() => {});

    await request(app).post('/api/openchamber/update-install').expect(200);
    await new Promise(resolve => setImmediate(resolve));
    await request(app).get('/api/openchamber/update-check?appType=web&reportUsage=false&updateStatus=true').expect(503, {
      code: 'DESKTOP_UPDATE_RESTART_FAILED', error: 'Signature rejected',
    });
    expect(desktopUpdater.check).not.toHaveBeenCalled();
    expect(logError).toHaveBeenCalledOnce();
    // Availability remains reachable after a browser reload, so users can retry.
    await request(app).get('/api/openchamber/update-check?appType=web&reportUsage=false').expect(200);

    await request(app).post('/api/openchamber/update-install').expect(200);
    await new Promise(resolve => setImmediate(resolve));
    const response = await request(app).get('/api/openchamber/update-check?appType=web&reportUsage=false').expect(200);
    expect(response.body.currentVersion).toBe('1.17.0');
    expect(response.body.updateOwner).toBe('electron-updater');
    expect(installer.checkForUpdate).not.toHaveBeenCalled();
    expect(installer.beginInstall).not.toHaveBeenCalled();
    logError.mockRestore();
  });

  it('rejects native checks without a bridge and preserves explicit non-web checks', async () => {
    const { app, installer } = createApp({ environment: { OPENCHAMBER_RUNTIME: 'desktop' } });
    await request(app).get('/api/openchamber/update-check?appType=web').expect(503, {
      available: false, code: 'DESKTOP_UPDATER_UNAVAILABLE', error: 'The desktop updater is not available.',
    });
    expect(installer.checkForUpdate).not.toHaveBeenCalled();
    await request(app).get('/api/openchamber/update-check?appType=desktop-electron').expect(200);
    expect(checkForUpdates).toHaveBeenCalledOnce();
  });

  it('uses electron-updater to check for Web client updates', async () => {
    const desktopUpdater = {
      check: vi.fn(async () => ({ available: true, currentVersion: '1.17.0', version: '1.17.1' })),
      install: vi.fn(),
      restart: vi.fn(),
    };
    const { app, installer } = createApp({ environment: { OPENCHAMBER_RUNTIME: 'desktop' }, desktopUpdater });

    await request(app)
      .get('/api/openchamber/update-check?appType=web&reportUsage=false')
      .expect(200, {
        available: true,
        currentVersion: '1.17.0',
        version: '1.17.1',
        packageManager: 'electron',
        updateOwner: 'electron-updater',
      });

    expect(desktopUpdater.check).toHaveBeenCalledOnce();
    expect(installer.checkForUpdate).not.toHaveBeenCalled();
  });

  it.each([
    ['a desktop release ahead of npm', '2.9.1', '2.10.0'],
    ['a Canary build', '2.10.0', '2.10.1-canary.20261219.64'],
  ])('passes on %s offered by a host whose desktop app is closed, without asking npm', async (_name, currentVersion, version) => {
    checkForUpdates.mockResolvedValue({ available: false, currentVersion });
    const desktopUpdater = {
      check: vi.fn(async () => ({ available: true, currentVersion, version, installBlocked: 'desktop-host' })),
      install: vi.fn(),
      restart: vi.fn(),
    };
    const { app } = createApp({ environment: { OPENCHAMBER_RUNTIME: 'desktop' }, desktopUpdater });

    await request(app).get('/api/openchamber/update-check?appType=web').expect(200, {
      available: true,
      currentVersion,
      version,
      installBlocked: 'desktop-host',
      packageManager: 'electron',
      updateOwner: 'electron-updater',
    });
    expect(checkForUpdates).not.toHaveBeenCalled();
  });

  it('answers a failed desktop release lookup with an error, not with "up to date"', async () => {
    const failure = 'Unable to check for updates (HTTP 504)';
    const desktopUpdater = {
      check: vi.fn(async () => { throw new Error(failure); }),
      install: vi.fn(),
      restart: vi.fn(),
    };
    const { app } = createApp({ environment: { OPENCHAMBER_RUNTIME: 'desktop' }, desktopUpdater });
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const response = await request(app).get('/api/openchamber/update-check?appType=web').expect(500);
    expect(response.body.error).toBe(failure);
    expect(checkForUpdates).not.toHaveBeenCalled();
  });

  it('installs through electron-updater and restarts after responding', async () => {
    const desktopUpdater = {
      check: vi.fn(),
      install: vi.fn(async () => ({ available: true, version: '1.17.1' })),
      restart: vi.fn(),
    };
    const { app, installer } = createApp({ environment: { OPENCHAMBER_RUNTIME: 'desktop' }, desktopUpdater });

    await request(app)
      .post('/api/openchamber/update-install')
      .expect(200, {
        success: true,
        message: 'Desktop update downloaded, host will restart shortly',
        version: '1.17.1',
        packageManager: 'electron',
        updateOwner: 'electron-updater',
        autoRestart: true,
        restartManager: 'electron-updater',
      });
    await new Promise((resolve) => setImmediate(resolve));

    expect(desktopUpdater.install).toHaveBeenCalledOnce();
    expect(desktopUpdater.restart).toHaveBeenCalledOnce();
    expect(installer.beginInstall).not.toHaveBeenCalled();
  });

  it('refuses a remote install the desktop host must run on its own screen, without restarting', async () => {
    const desktopUpdater = {
      check: vi.fn(),
      install: vi.fn(async () => ({ available: true, version: '1.17.1', installBlocked: 'desktop-host' })),
      restart: vi.fn(),
    };
    const { app } = createApp({ environment: { OPENCHAMBER_RUNTIME: 'desktop' }, desktopUpdater });

    await request(app).post('/api/openchamber/update-install').expect(409, {
      code: 'DESKTOP_UPDATE_LOCAL_ONLY',
      error: 'Update OpenChamber on the computer it runs on.',
    });
    await new Promise((resolve) => setImmediate(resolve));

    expect(desktopUpdater.restart).not.toHaveBeenCalled();
  });

  it('fails safely when the Electron updater bridge is unavailable', async () => {
    const { app, installer } = createApp({ environment: { OPENCHAMBER_RUNTIME: 'desktop' } });
    await request(app).post('/api/openchamber/update-install').expect(503, {
      code: 'DESKTOP_UPDATER_UNAVAILABLE',
      error: 'The desktop updater is not available.',
    });
    expect(installer.beginInstall).not.toHaveBeenCalled();
  });
});

describe('OpenChamber foreground update route', () => {
  it.each([false, 7, 'daemon', []])('keeps primitive instance documents as missing launch fields: %j', async (document) => {
    const { app, dependencies } = createApp();
    dependencies.fs.promises.readFile.mockResolvedValue(JSON.stringify(document));

    const response = await request(app).get('/api/openchamber/update-check?appType=web').expect(200);

    expect(response.body.installBlocked).toBe('service-manager');
  });

  it('keeps the null instance document failure', async () => {
    const { app, dependencies } = createApp();
    dependencies.fs.promises.readFile.mockResolvedValue('null');
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await request(app).get('/api/openchamber/update-check?appType=web').expect(500, {
      available: false,
      error: "Cannot read properties of null (reading 'launchMode')",
    });
  });

  it('marks an available update as blocked when the foreground server has no service manager', async () => {
    const { app } = createApp();

    const response = await request(app).get('/api/openchamber/update-check?appType=web').expect(200);

    expect(response.body).toMatchObject({ available: true, installBlocked: 'service-manager' });
  });

  it('leaves the update installable for a systemd-owned server', async () => {
    const systemd = createApp({ environment: { INVOCATION_ID: 'systemd-invocation' } });

    for (const { app } of [systemd]) {
      const response = await request(app).get('/api/openchamber/update-check?appType=web').expect(200);
      expect(response.body.installBlocked).toBeUndefined();
    }
  });

});

describe('OpenChamber host-owned update routes', () => {
  it('reports no self-update and never consults the channel when the host owns updates', async () => {
    const { app, installer } = createApp({ selfUpdate: false });
    const response = await request(app).get('/api/openchamber/update-check?appType=web').expect(200);
    expect(response.body).toMatchObject({ available: false, currentVersion: '1.0.0', version: null, updateOwner: 'external', installation: { state: 'installed' } });
    expect(installer.checkForUpdate).not.toHaveBeenCalled();
    expect(installer.noteAvailable).not.toHaveBeenCalled();
  });

  it('refuses installation when the host owns updates', async () => {
    const { app, installer } = createApp({ selfUpdate: false });
    await request(app).post('/api/openchamber/update-install').expect(409, {
      code: 'UPDATE_OWNER_EXTERNAL',
      error: 'OpenChamber updates are managed by the host, not from this UI.',
    });
    expect(installer.beginInstall).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  });

  it('keeps non-web client checks unaffected by the host-owned flag', async () => {
    const { app, installer } = createApp({ selfUpdate: false });
    const response = await request(app).get('/api/openchamber/update-check?appType=mobile-capacitor&platform=android').expect(200);
    expect(checkForUpdates).toHaveBeenCalledOnce();
    expect(installer.checkForUpdate).not.toHaveBeenCalled();
    expect(response.body).toMatchObject({ available: true, version: '2.0.0' });
  });
});

describe('OpenChamber validated update routes', () => {
  it('uses the canonical managed root for installation and restart recovery', async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'openchamber-route-root-'));
    const actualInstallRoot = path.join(root, 'managed-install');
    const configuredInstallRoot = path.join(root, 'install');
    const transactionId = '12345678-1234-4123-8123-123456789abc';
    try {
      await fsp.mkdir(actualInstallRoot);
      await fsp.symlink(actualInstallRoot, configuredInstallRoot);
      const canonicalInstallRoot = await fsp.realpath(actualInstallRoot);
      const { dependencies } = createApp({
        environment: { OPENCHAMBER_MANAGED_INSTALL_ROOT: configuredInstallRoot },
        survivingTransaction: { schemaVersion: 3, transactionId },
      });
      expect(dependencies.createValidatedReleaseInstaller).toHaveBeenCalledWith(expect.objectContaining({ installRoot: canonicalInstallRoot }));
      await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce());
      expect(spawn).toHaveBeenCalledWith(process.execPath, expect.arrayContaining([
        '--delayed-fallback',
        path.join(canonicalInstallRoot, 'restart-transaction.json'),
        '--transaction-id',
        transactionId,
      ]), expect.objectContaining({ detached: true }));
    } finally {
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('reports available and lifecycle state without claiming installation', async () => {
    const { app, installer } = createApp();
    const response = await request(app).get('/api/openchamber/update-check?appType=web').expect(200);
    expect(installer.checkForUpdate).toHaveBeenCalledOnce();
    expect(response.body).toMatchObject({ available: true, channel: 'j2k', channelRepository: 'jameskorzekwa/openchamber', installation: { state: 'available', targetVersion: '2.0.0' } });

    const statusResponse = await request(app).get('/api/openchamber/update-status').expect(200);
    expect(statusResponse.body).toMatchObject({ state: 'available' });
  });

  it('starts an ID-bound detached fallback for a journal surviving startup', async () => {
    const transactionId = '12345678-1234-4123-8123-123456789abc';
    const canonicalManagedInstallRoot = '/Volumes/T9-OpenCode/openchamber';
    createApp({ survivingTransaction: { schemaVersion: 3, transactionId }, canonicalManagedInstallRoot });
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce());
    expect(spawn).toHaveBeenCalledWith(process.execPath, expect.arrayContaining([
      '--delayed-fallback',
      path.join(canonicalManagedInstallRoot, 'restart-transaction.json'),
      '--transaction-id',
      transactionId,
    ]), expect.objectContaining({ detached: true }));
  });

  it('rejects installs without an external process manager', async () => {
    const { app, installer } = createApp();
    await request(app).post('/api/openchamber/update-install').expect(409, {
      error: 'In-app updates require an external process manager. Set OPENCHAMBER_SYSTEMD_UNIT under systemd or OPENCHAMBER_UPDATE_RESTART_ON_EXIT=true for another manager.',
    });
    expect(installer.beginInstall).not.toHaveBeenCalled();
  });

  it('accepts installation and hands restart to an external process manager', async () => {
    vi.useFakeTimers();
    const { app, installer, dependencies } = createApp({
      environment: {
        OPENCHAMBER_UPDATE_RESTART_ON_EXIT: 'true',
        OPENCHAMBER_MANAGED_LAUNCHER: path.join(os.homedir(), '.local', 'share', 'openchamber', 'bin', 'openchamber-managed'),
      },
    });
    const response = await request(app).post('/api/openchamber/update-install').expect(202);
    expect(response.body).toMatchObject({ accepted: true, installation: { state: 'restarting', targetVersion: '2.0.0' } });
    await vi.waitFor(() => expect(installer.beginInstall).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(dependencies.process.kill).toHaveBeenCalledWith(1234, 0));
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(spawn).toHaveBeenNthCalledWith(1, process.execPath, expect.arrayContaining(['--delayed-fallback', '/tmp/openchamber-install/restart-transaction.json', '--transaction-id']), expect.objectContaining({ detached: true }));
    expect(spawn).toHaveBeenNthCalledWith(2, process.execPath, expect.arrayContaining(['/tmp/openchamber-install/restart-transaction.json', '--transaction-id']), expect.objectContaining({ detached: true }));
    await vi.advanceTimersByTimeAsync(250);
    expect(dependencies.process.kill).toHaveBeenCalledWith(1234, 'SIGTERM');
    await request(app).post('/api/openchamber/update-install').expect(409);
    expect(installer.beginInstall).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  it('queues only the restart through systemd after installation', async () => {
    const { app, installer } = createApp({
      environment: { INVOCATION_ID: 'systemd', OPENCHAMBER_SYSTEMD_UNIT: 'openchamber@home.service' },
    });
    await request(app).post('/api/openchamber/update-install').expect(202);
    await vi.waitFor(() => expect(spawnSync).toHaveBeenCalledTimes(2));
    expect(migrateSystemdServiceToManagedLauncher).toHaveBeenCalledWith(expect.objectContaining({
      unit: 'openchamber@home.service',
      fallbackCliPath: '/opt/openchamber/bin/cli.js',
    }));
    expect(writeRestartTransaction).toHaveBeenCalledWith('/tmp/openchamber-install/restart-transaction.json', expect.objectContaining({
      targetVersion: '2.0.0',
      targetRevision: '2'.repeat(40),
      manager: 'systemd',
      phase: 'prepared',
      systemd: { unit: 'openchamber@home.service', ...rollbackState },
    }));
    expect(spawnSync).toHaveBeenNthCalledWith(1, 'systemd-run', expect.arrayContaining([
      '--on-active=90s',
      '--fallback',
      '/tmp/openchamber-install/restart-transaction.json',
    ]), expect.objectContaining({ timeout: 5000 }));
    expect(spawnSync).toHaveBeenNthCalledWith(2, 'systemd-run', expect.arrayContaining([
      '--collect',
      process.execPath,
      '/tmp/openchamber-install/restart-transaction.json',
    ]), expect.objectContaining({ timeout: 5000 }));
    expect(writeRestartTransaction.mock.invocationCallOrder[0]).toBeLessThan(spawnSync.mock.invocationCallOrder[0]);
    expect(spawnSync.mock.invocationCallOrder[0]).toBeLessThan(applyService.mock.invocationCallOrder[0]);
    expect(installer.beginInstall).toHaveBeenCalledOnce();
  });

  it('does not exit when a durable supervisor helper cannot be launched', async () => {
    spawn.mockReturnValueOnce({ pid: 4321, unref: vi.fn() }).mockReturnValueOnce({ pid: undefined, error: new Error('spawn failed'), unref: vi.fn() });
    const { app, installer, dependencies } = createApp({
      environment: {
        OPENCHAMBER_UPDATE_RESTART_ON_EXIT: 'true',
        OPENCHAMBER_MANAGED_LAUNCHER: path.join(os.homedir(), '.local', 'share', 'openchamber', 'bin', 'openchamber-managed'),
      },
    });
    await request(app).post('/api/openchamber/update-install').expect(202);
    await vi.waitFor(() => expect(installer.getStatus().state).toBe('rollback'));
    expect(dependencies.process.kill).not.toHaveBeenCalled();
    expect(cancelRestartTransaction).toHaveBeenCalled();
  });

  it('restores the systemd service before installer selection rollback when restart handoff fails', async () => {
    spawnSync.mockReturnValue({ status: 1, stdout: '', stderr: 'queue failed' });
    const { app } = createApp({ environment: { INVOCATION_ID: 'systemd' } });
    await request(app).post('/api/openchamber/update-install').expect(500);
    await vi.waitFor(() => expect(rollbackService).toHaveBeenCalledOnce());
  });

  for (const state of ['busy', 'unknown']) {
    it(`refuses to install when the managed shell state is ${state}`, async () => {
      const { app, installer } = createApp({ environment: { INVOCATION_ID: 'systemd' }, readShells: async () => state });
      const result = await request(app).post('/api/openchamber/update-install').expect(409);
      expect(result.body.code).toBe(state === 'busy' ? 'UPDATE_SHELL_BUSY' : 'UPDATE_SHELL_UNKNOWN');
      expect(installer.beginInstall).not.toHaveBeenCalled();
    });
  }

  it('rolls back instead of restarting when a shell command starts during the install', async () => {
    const readShells = vi.fn(async () => 'busy').mockImplementationOnce(async () => 'idle');
    const { app, installer } = createApp({ environment: { INVOCATION_ID: 'systemd' }, readShells });
    await request(app).post('/api/openchamber/update-install').expect(202);
    await vi.waitFor(() => expect(cancelRestartTransaction).toHaveBeenCalledOnce());
    expect(installer.getStatus()).toMatchObject({ state: 'rollback', error: expect.stringContaining('A shell command is running') });
    expect(activateRestartTransaction).not.toHaveBeenCalled();
  });

  it('answers the CLI with the serving process, its unit and the shell state', async () => {
    const { app } = createApp({ environment: { INVOCATION_ID: 'systemd' }, readShells: async () => 'busy' });
    await request(app).get('/api/openchamber/update-shells').expect(200, { pid: 1234, unit: 'openchamber.service', state: 'busy' });
  });

  it('rejects malformed systemd ownership and concurrent installs', async () => {
    const installer = createInstaller();
    installer.isInstalling.mockReturnValue(true);
    const { app } = createApp({
      environment: { INVOCATION_ID: 'systemd', OPENCHAMBER_SYSTEMD_UNIT: 'openchamber.service;rm' },
      installer,
    });
    await request(app).post('/api/openchamber/update-install').expect(409);
    expect(installer.beginInstall).not.toHaveBeenCalled();
  });
});

describe('OpenChamber update that needs a newer OpenCode', () => {
  beforeEach(() => {
    requiredOpenCodeVersion = '2.3.0';
  });

  it('marks the update as blocked with both OpenCode versions, ahead of the other blocks', async () => {
    const { app } = createApp();

    const response = await request(app).get('/api/openchamber/update-check?appType=web').expect(200);

    expect(fetchRegistryMetadata).toHaveBeenCalledWith(expect.stringContaining('/2.0.0'), expect.any(Object));
    expect(response.body).toMatchObject({
      available: true,
      installBlocked: 'opencode-version',
      requiredOpenCodeVersion: '2.3.0',
      openCodeVersion: '2.2.6',
    });
  });

  it('gives a container its host steps first and keeps the OpenCode versions beside them', async () => {
    const { app, installer } = createApp({ environment: { INVOCATION_ID: 'systemd', CONTAINER: 'docker' } });

    const check = await request(app).get('/api/openchamber/update-check?appType=web').expect(200);
    expect(check.body).toMatchObject({ installBlocked: 'container', requiredOpenCodeVersion: '2.3.0', openCodeVersion: '2.2.6' });
    const install = await request(app).post('/api/openchamber/update-install').expect(409);
    expect(install.body.code).toBe('CONTAINER_UPDATE_MANUAL');
    expect(installer.beginInstall).not.toHaveBeenCalled();
  });

  it('refuses the install before anything runs', async () => {
    const { app, installer } = createApp({ storedOptions: { launchMode: 'daemon' } });

    await request(app).post('/api/openchamber/update-install').expect(409, {
      code: 'OPENCODE_TOO_OLD',
      error: 'OpenChamber 2.0.0 needs OpenCode 2.3.0. This server has 2.2.6. Update OpenCode first.',
      requiredOpenCodeVersion: '2.3.0',
      openCodeVersion: '2.2.6',
    });
    expect(installer.beginInstall).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  });

  it('blocks nothing when OpenCode is new enough, its version is unknown, or the release names no minimum', async () => {
    const cases = [
      { openCodeVersion: '2.3.0', required: '2.3.0' },
      { openCodeVersion: null, required: '2.3.0' },
      { openCodeVersion: '2.2.6', required: null },
    ];
    for (const { openCodeVersion, required } of cases) {
      requiredOpenCodeVersion = required;
      const { app } = createApp({ environment: { INVOCATION_ID: 'systemd' }, openCodeVersion });
      const response = await request(app).get('/api/openchamber/update-check?appType=web').expect(200);
      expect(response.body.installBlocked).toBeUndefined();
    }
  });
});

describe('OpenChamber web update route on Windows', () => {
  it('refuses an unmanaged installation rather than bypassing the validated channel with npm', async () => {
    const { app, installer } = createApp({
      platform: 'win32',
      execPath: 'C:\\Program Files\\nodejs\\node.exe',
      environment: { ComSpec: 'C:\\Windows\\system32\\cmd.exe' },
      storedOptions: { launchMode: 'daemon', port: 7897, uiPassword: 'pa%ss' },
    });
    await request(app).post('/api/openchamber/update-install').expect(409);
    expect(installer.beginInstall).not.toHaveBeenCalled();
  });
});

describe('managed shells during a web update', () => {
  it.skipIf(process.platform !== 'linux')('protects daemon commands that outlive their loaded location', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : input);
      return Response.json(url.pathname === '/api/info' ? { pid: process.pid } : []);
    });
    const source = {
      state: { openCodeProcess: { pid: process.pid }, isOpenCodeReady: true },
      buildOpenCodeUrl: () => 'http://opencode.test/', getOpenCodeAuthHeaders: () => ({}),
    };
    const daemon = spawnProcess(process.execPath, ['-e', `
      process.title = 'opencode-pty';
      const command = require('node:child_process').spawn('cat', { stdio: ['pipe', 'ignore', 'ignore'] });
      process.stdin.pipe(command.stdin);
      command.once('spawn', () => process.stdout.write('ready'));
    `]);
    const closed = once(daemon, 'close');
    try {
      await once(daemon.stdout, 'data');
      expect(await readUpdateShells(source)).toBe('busy');
      source.state.openCodeProcess = { pid: process.ppid };
      expect(await readUpdateShells(source)).toBe('busy');
      source.state.openCodeProcess = { pid: daemon.pid };
      expect(await readUpdateShells(source)).toBe('unknown');
      source.state.openCodeProcess = { pid: process.pid };
    } finally {
      daemon.stdin.end();
      await closed;
    }
    expect(await readUpdateShells(source)).toBe('idle');
  });

  it('finds a shell in a second loaded location without an active session or job', async () => {
    const state = { openCodeProcess: { pid: process.pid }, isOpenCodeReady: true };
    const source = { state, buildOpenCodeUrl: () => 'http://opencode.test/', getOpenCodeAuthHeaders: () => ({}) };
    const locations = [{ directory: '/empty' }, { directory: '/also open' }];
    const seen = [];
    let second = Response.json({ data: [{ status: 'running' }] });
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.pathname === '/api/debug/location') return Response.json(locations);
      if (url.pathname === '/api/info') return Response.json({ pid: process.pid });
      if (url.pathname !== '/api/shell') return new Response(null, { status: 404 });
      const directory = url.searchParams.get('location[directory]');
      seen.push(directory);
      return directory === '/also open' ? second : Response.json({ data: [] });
    });
    expect(await readUpdateShells(source)).toBe('busy');
    expect(seen).toEqual(['/empty', '/also open']);
    second = new Response(null, { status: 503 });
    expect(await readUpdateShells(source)).toBe('unknown');
    second = Response.json({ data: [] });
    expect(await readUpdateShells(source)).toBe('idle');
    fetch.mockClear();
    state.isExternalOpenCode = true;
    expect(await readUpdateShells(source)).toBe('idle');
    expect(fetch).not.toHaveBeenCalled();
  });
});
