/**
 * @vitest-environment jsdom
 * tests/unit/phase1-fixes.test.ts
 * Verifies Phase 1 fixes: Real QR rendering, DOCX rId image mapping,
 * non-pausing proctoring timer, and AI Sensei API key input preservation.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderQrToDataUrl } from '../../src/shared/components/qr-renderer';
import {
  parseDocxRelTargets,
  injectDocxEmbeddedImageTokens,
  extractEmbeddedImgFromChunk,
} from '../../workers/document-parser.worker';
import { ProctoringService } from '../../src/features/proctoring/proctoring-service';
import { aiSenseiDrawer } from '../../src/features/ai-tutor/ai-sensei-drawer';

describe('Phase 1 Fixes Verification', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    const store: Record<string, string> = {};
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => { store[k] = v; },
      removeItem: (k: string) => { delete store[k]; },
      clear: () => { Object.keys(store).forEach((k) => delete store[k]); },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('generates a real ISO/IEC 18004 QR Code data URL', async () => {
    const dataUrl = await renderQrToDataUrl('https://omniquiz.app/?room=123456', 180);
    expect(dataUrl.startsWith('data:image/png;base64,')).toBe(true);
    expect(dataUrl.length).toBeGreaterThan(200);
  });

  it('maps DOCX <w:drawing> rId to exact word/media/* path and cleans token from question chunk', () => {
    const relsXml = `
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId7" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image2.png"/>
      </Relationships>
    `;
    const relMap = parseDocxRelTargets(relsXml);
    expect(relMap['rId7']).toBe('word/media/image2.png');

    const docXml = '<w:p><w:r><w:t>Câu 3: Quan sát đồ thị</w:t></w:r><w:r><w:drawing><a:blip r:embed="rId7"/></w:drawing></w:r></w:p>';
    const injected = injectDocxEmbeddedImageTokens(docXml, relMap);
    expect(injected).toContain('[EMBEDDED_IMG:word/media/image2.png]');

    const { cleanedChunk, diagramUrl } = extractEmbeddedImgFromChunk(
      'Câu 3: Quan sát đồ thị [EMBEDDED_IMG:word/media/image2.png]\nA. 1\nB. 2',
      { 'word/media/image2.png': 'data:image/png;base64,MOCKDATA' }
    );
    expect(diagramUrl).toBe('data:image/png;base64,MOCKDATA');
    expect(cleanedChunk).not.toContain('[EMBEDDED_IMG:');
  });

  it('does NOT pause exam timer when proctoring records a violation', async () => {
    vi.useFakeTimers();
    const proctor = new ProctoringService();
    const onTimerPause = vi.fn();
    const onTier1Warning = vi.fn();

    await proctor.startProctoring({
      onTier1Warning,
      onTier2Modal: vi.fn(),
      onTier3Disqualified: vi.fn(),
      onTimerPause,
      onTimerResume: vi.fn(),
    });

    vi.advanceTimersByTime(5000);

    // Trigger contextmenu violation
    document.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));

    expect(onTier1Warning).toHaveBeenCalledTimes(1);
    expect(onTimerPause).not.toHaveBeenCalled();

    proctor.stopProctoring();
  });

  it('preserves #input-sensei-gemini-key input element in AI Sensei Drawer', () => {
    aiSenseiDrawer.open(null, 0);
    const inputEl = document.getElementById('input-sensei-gemini-key') as HTMLInputElement | null;
    expect(inputEl).not.toBeNull();
    expect(inputEl?.tagName).toBe('INPUT');
    aiSenseiDrawer.close();
  });
});
