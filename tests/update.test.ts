import { describe, expect, it } from 'vitest';
import { compareSemver } from '../apps/web/src/actions';

describe('compareSemver', () => {
  it('compares standard semantic versions with or without v prefix', () => {
    expect(compareSemver('0.1.24', '0.1.23')).toBe(1);
    expect(compareSemver('v0.2.0', '0.1.99')).toBe(1);
    expect(compareSemver('1.0.0', '0.99.99')).toBe(1);
    expect(compareSemver('v0.1.23', '0.1.23')).toBe(0);
    expect(compareSemver('0.1.22', '0.1.23')).toBe(-1);
  });

  it('ranks stable releases above pre-releases of the same version', () => {
    expect(compareSemver('0.2.0', '0.2.0-beta.1')).toBe(1);
    expect(compareSemver('0.2.0-beta.1', '0.2.0')).toBe(-1);
    expect(compareSemver('0.2.0-beta.2', '0.2.0-beta.1')).toBe(1);
  });
});
