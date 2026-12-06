import { describe, expect, it } from 'vitest';

import { isPushTestEnabled } from '@/core/notifications/push-test-availability';

describe('isPushTestEnabled', () => {
  it('enables the manual push test only in development builds', () => {
    expect(isPushTestEnabled(true)).toBe(true);
    expect(isPushTestEnabled(false)).toBe(false);
  });
});
