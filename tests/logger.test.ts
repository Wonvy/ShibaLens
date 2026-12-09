import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearLogs,
  createLogger,
  formatLogEntry,
  formatLogsText,
  getLogs,
  setLogSink,
  subscribeLogs,
} from '../packages/platform/src/logger';

describe('Structured logger', () => {
  beforeEach(() => {
    setLogSink(null);
    clearLogs();
  });

  it('records scoped entries, notifies subscribers, and extracts Error stack', () => {
    const onChange = vi.fn();
    const unsub = subscribeLogs(onChange);
    const log = createLogger('loader');

    log.info('Loading started', { file: 'test.dxf', bytes: 1024 });
    const err = new TypeError("Cannot read properties of undefined (reading 'texture')");
    log.error('Parse failed', { error: err, stage: 'building' });

    const list = getLogs();
    expect(list.length).toBe(2);
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(list[0].scope).toBe('loader');
    expect(list[0].detail).toContain('test.dxf');
    expect(list[1].level).toBe('error');
    expect(list[1].detail).toContain('TypeError');
    expect(list[1].detail).toContain('building');
    expect(list[1].stack).toContain('TypeError');

    const formatted = formatLogEntry(list[1]);
    expect(formatted).toContain('[ERROR]');
    expect(formatted).toContain('[loader]');
    expect(formatted).toContain('Parse failed');

    const report = formatLogsText(list, { Version: '0.1.15' });
    expect(report).toContain('ShibaLens Diagnostic Log');
    expect(report).toContain('Version: 0.1.15');

    unsub();
  });

  it('handles circular references safely without throwing', () => {
    const log = createLogger('test');
    const obj: Record<string, unknown> = { name: 'loop' };
    obj.self = obj;
    log.warn('Circular payload', obj);
    expect(getLogs()[0].detail).toContain('[Circular]');
  });

  it('flushes errors immediately to mounted log sink', () => {
    const lines: string[] = [];
    setLogSink((batch) => {
      lines.push(...batch);
    });
    const log = createLogger('dxf');
    log.error('Boom', new Error('bad entity'));
    expect(lines.length).toBe(1);
    expect(lines[0]).toContain('[dxf] Boom');
    expect(lines[0]).toContain('bad entity');
  });
});
