/**
 * src/shared/components/qr-renderer.ts
 * Real ISO/IEC 18004 QR Code rendering powered by `qrcode`.
 */

import QRCode from 'qrcode';

export async function renderQrToCanvas(
  canvas: HTMLCanvasElement,
  content: string,
  size: number = 200
): Promise<boolean> {
  if (!canvas || !content) return false;
  canvas.width = size;
  canvas.height = size;

  try {
    await QRCode.toCanvas(canvas, content, {
      width: size,
      margin: 2,
      errorCorrectionLevel: 'H',
      color: {
        dark: '#0f172a',
        light: '#ffffff',
      },
    });
    return true;
  } catch {
    return false;
  }
}

export async function renderQrToDataUrl(content: string, size: number = 200): Promise<string> {
  if (!content) return '';
  return QRCode.toDataURL(content, {
    width: size,
    margin: 2,
    errorCorrectionLevel: 'H',
    color: {
      dark: '#0f172a',
      light: '#ffffff',
    },
  });
}
