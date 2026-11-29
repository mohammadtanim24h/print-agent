import { describe, expect, it } from 'vitest';
import { DEFAULT_80MM_PROFILE, renderProfileFromPrinterConfig } from '../src/main/render/profile';
import { makeProfile } from './helpers/printers';

describe('DEFAULT_80MM_PROFILE', () => {
  it('carries sensible 80mm defaults', () => {
    expect(DEFAULT_80MM_PROFILE.paperWidthMm).toBe(80);
    expect(DEFAULT_80MM_PROFILE.printableDots).toBe(576);
    expect(DEFAULT_80MM_PROFILE.charsPerLine).toBe(48);
    expect(DEFAULT_80MM_PROFILE.codepage).toBe('cp437');
    expect(DEFAULT_80MM_PROFILE.capabilities).toEqual({
      cut: true,
      qrCode: true,
      barcode128: true,
    });
  });
});

describe('renderProfileFromPrinterConfig', () => {
  it('maps a stored printer profile onto a render profile', () => {
    const p = renderProfileFromPrinterConfig(
      makeProfile({ paperWidthMm: 58, printableDots: 384, charsPerLine: 32 }),
    );
    expect(p).toEqual({
      paperWidthMm: 58,
      printableDots: 384,
      charsPerLine: 32,
      codepage: 'cp437',
      capabilities: { cut: true, qrCode: false, barcode128: false },
    });
  });

  it('honors disabled cutting', () => {
    const p = renderProfileFromPrinterConfig(
      makeProfile({
        capabilities: {
          cut: false,
          qrCode: true,
          barcode128: true,
          statusPolling: false,
        },
      }),
    );
    expect(p.capabilities.cut).toBe(false);
  });

  it('maps exactly the five layout/capability keys (no extra renderer surface)', () => {
    const p = renderProfileFromPrinterConfig(makeProfile());
    expect(Object.keys(p).sort()).toEqual([
      'capabilities',
      'charsPerLine',
      'codepage',
      'paperWidthMm',
      'printableDots',
    ]);
  });
});
