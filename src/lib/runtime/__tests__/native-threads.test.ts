/**
 * @jest-environment node
 */
import { applyNativeThreadDefaults, defaultRayonThreads } from '../native-threads';

describe('defaultRayonThreads', () => {
  it('uses a quarter of the CPUs', () => {
    expect(defaultRayonThreads(16)).toBe(4);
  });
  it('never goes above the max on a large host', () => {
    expect(defaultRayonThreads(112)).toBe(8);
  });
  it('never goes below the min on a small host', () => {
    expect(defaultRayonThreads(2)).toBe(2);
  });
});

describe('applyNativeThreadDefaults', () => {
  it('sets RAYON_NUM_THREADS when it is not set', () => {
    const env: Record<string, string | undefined> = {};
    applyNativeThreadDefaults(env, 112);
    expect(env.RAYON_NUM_THREADS).toBe('8');
  });
  it('keeps a value the operator set', () => {
    const env: Record<string, string | undefined> = { RAYON_NUM_THREADS: '3' };
    applyNativeThreadDefaults(env, 112);
    expect(env.RAYON_NUM_THREADS).toBe('3');
  });
  it('replaces a value that is not a positive whole number', () => {
    const env: Record<string, string | undefined> = { RAYON_NUM_THREADS: '0' };
    applyNativeThreadDefaults(env, 16);
    expect(env.RAYON_NUM_THREADS).toBe('4');
  });
});
