import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isClamAvailable, scanFile, scannersRequired } from '../src/clamav.js';

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn }));

function scannerResult(result: { code: number | null; output?: string; stderr?: string } | Error) {
  spawn.mockImplementationOnce(() => {
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    const child = Object.assign(new EventEmitter(), { stdout, stderr });
    queueMicrotask(() => {
      if (result instanceof Error) {
        child.emit('error', result);
        return;
      }
      if (result.output) stdout.emit('data', Buffer.from(result.output));
      if (result.stderr) stderr.emit('data', Buffer.from(result.stderr));
      child.emit('close', result.code);
    });
    return child;
  });
}

describe('ClamAV', () => {
  beforeEach(() => spawn.mockReset());
  afterEach(() => vi.unstubAllEnvs());

  it('passes the descriptor flag and scan timeout to the daemon', async () => {
    scannerResult({ code: 0, output: '/tmp/font: OK' });

    await expect(scanFile('/tmp/font', 1500)).resolves.toEqual({ isVirus: false, virusName: null });
    expect(spawn).toHaveBeenCalledWith('clamdscan', ['--no-summary', '--fdpass', '/tmp/font'], expect.objectContaining({ timeout: 1500 }));
  });

  it('falls back to the standalone scanner and reports an infection', async () => {
    scannerResult(new Error('daemon unavailable'));
    scannerResult({ code: 1, output: '/tmp/font: Test.Signature FOUND' });

    await expect(scanFile('/tmp/font')).resolves.toEqual({ isVirus: true, virusName: 'Test.Signature' });
    expect(spawn).toHaveBeenLastCalledWith('clamscan', ['--no-summary', '/tmp/font'], expect.any(Object));
  });

  it('rejects when neither scanner can complete', async () => {
    scannerResult({ code: 2, stderr: 'daemon unavailable' });
    scannerResult({ code: null, stderr: 'timeout' });

    await expect(scanFile('/tmp/font')).rejects.toThrow('clamscan завершился без кода: timeout');
  });

  it('checks both installed commands', async () => {
    scannerResult(new Error('standalone unavailable'));
    scannerResult({ code: 0 });
    await expect(isClamAvailable()).resolves.toBe(true);

    scannerResult(new Error('standalone unavailable'));
    scannerResult(new Error('daemon unavailable'));
    await expect(isClamAvailable()).resolves.toBe(false);
  });

  it('requires scanners in production unless explicitly disabled', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('MEDIA_REQUIRE_SCANNERS', undefined);
    expect(scannersRequired()).toBe(true);
    vi.stubEnv('MEDIA_REQUIRE_SCANNERS', '0');
    expect(scannersRequired()).toBe(false);
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('MEDIA_REQUIRE_SCANNERS', '1');
    expect(scannersRequired()).toBe(true);
  });
});
