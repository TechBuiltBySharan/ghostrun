import { describe, expect, it } from 'vitest';
import { assertPageScriptAllowed } from '../../packages/security/src/page-script-policy';

describe('page script policy', () => {
  it('blocks arbitrary script actions by default', () => {
    expect(() => assertPageScriptAllowed(false, 'document.title')).toThrow(/disabled/);
    expect(() => assertPageScriptAllowed(false, 'window.csvPayload', 'wait:condition')).toThrow(/wait:condition action is disabled/);
  });
  it('allows a nonempty trusted script only after explicit opt-in', () => {
    expect(() => assertPageScriptAllowed(true, 'return document.title')).not.toThrow();
    for (const value of ['', ' ', undefined, null, 1]) {
      expect(() => assertPageScriptAllowed(true, value)).toThrow(/expression/);
    }
  });
});
