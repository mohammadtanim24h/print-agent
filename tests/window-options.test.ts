import { describe, expect, it } from 'vitest';
import { getCsp, getWindowOptions } from '../src/main/security/window-options';

describe('getWindowOptions', () => {
  const preloadPath = 'C:/app/out/preload/index.cjs';

  function webPrefs(devServerUrl?: string) {
    const opts = getWindowOptions(preloadPath, devServerUrl ? { devServerUrl } : {});
    const prefs = opts.webPreferences;
    if (prefs === undefined) throw new Error('webPreferences missing');
    return prefs;
  }

  it('hardens the webPreferences', () => {
    const prefs = webPrefs();
    expect(prefs.contextIsolation).toBe(true);
    expect(prefs.sandbox).toBe(true);
    expect(prefs.nodeIntegration).toBe(false);
    expect(prefs.nodeIntegrationInWorker).toBe(false);
    expect(prefs.webSecurity).toBe(true);
    expect(prefs.allowRunningInsecureContent).toBe(false);
    expect(prefs.experimentalFeatures).toBe(false);
    expect(prefs.preload).toBe(preloadPath);
  });

  it('disables devTools in production and enables them only in dev', () => {
    expect(webPrefs().devTools).toBe(false);
    expect(webPrefs('http://localhost:5173').devTools).toBe(true);
  });

  it('creates the window hidden (tray-first shell)', () => {
    const opts = getWindowOptions(preloadPath, {});
    expect(opts.show).toBe(false);
  });

  it('sets the brand window icon when given a path', () => {
    const iconPath = 'C:/app/out/renderer/icon.png';
    expect(getWindowOptions(preloadPath, {}, iconPath).icon).toBe(iconPath);
    expect(getWindowOptions(preloadPath, {}).icon).toBeUndefined();
  });
});

describe('getCsp', () => {
  it('is a restrictive self-only CSP by default (production)', () => {
    const csp = getCsp();
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).not.toContain('*');
  });

  it('keeps remote origins out even in the dev variant', () => {
    const csp = getCsp({ dev: true });
    expect(csp).toContain("script-src 'self' 'unsafe-inline'"); // react fast-refresh preamble
    expect(csp).toContain('ws://localhost:*'); // HMR websocket
    expect(csp).not.toContain('https://');
    expect(csp).not.toContain('unsafe-eval');
  });
});
