/**
 * @vitest-environment jsdom
 * tests/unit/rate-limit.test.ts
 * Verifies Client UI Rate Limit Lockout on PIN room verification.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { lobbyView } from '../../src/features/lobby/lobby-view';

describe('Anti-Brute-Force PIN Rate Limiting & UI Lock', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = `
      <div id="upload-section">
        <input type="text" id="input-join-pin" />
        <input type="text" class="otp-digit" />
        <input type="text" class="otp-digit" />
        <input type="text" class="otp-digit" />
        <input type="text" class="otp-digit" />
        <input type="text" class="otp-digit" />
        <input type="text" class="otp-digit" />
        <button id="btn-join-room">Vào phòng thi ➔</button>
      </div>
    `;
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  describe('Client UI Rate Limit Lockout', () => {
    it('should disable OTP digits and show countdown when rate limited', () => {
      const btnJoin = document.getElementById('btn-join-room') as HTMLButtonElement;
      const otpInputs = document.querySelectorAll<HTMLInputElement>('.otp-digit');
      const legacyInput = document.getElementById('input-join-pin') as HTMLInputElement;

      lobbyView.lockForRateLimit(60);

      // Inputs should be disabled
      otpInputs.forEach((inp) => expect(inp.disabled).toBe(true));
      expect(legacyInput.disabled).toBe(true);
      expect(btnJoin.disabled).toBe(true);
      expect(btnJoin.textContent).toBe('⏳ Chờ 60s...');

      // Advance 15 seconds
      vi.advanceTimersByTime(15000);
      expect(btnJoin.textContent).toBe('⏳ Chờ 45s...');

      // Advance full duration (45 remaining seconds)
      vi.advanceTimersByTime(45000);

      // Should be unlocked automatically
      otpInputs.forEach((inp) => expect(inp.disabled).toBe(false));
      expect(legacyInput.disabled).toBe(false);
      expect(btnJoin.disabled).toBe(false);
      expect(btnJoin.textContent).toBe('Vào phòng thi ➔');
    });
  });
});
