import { app } from 'electron';
import { join } from 'node:path';

/**
 * Path to the red/white brand mark used by the window and the tray.
 *
 * Dev: vite serves `public/` over HTTP, so the source copy is the only one on
 * disk. Packaged: the built asset sits beside out/renderer.
 */
export function brandIconPath(dev: boolean): string {
  return dev
    ? join(app.getAppPath(), 'src/renderer/public/icon.png')
    : join(__dirname, '../renderer/icon.png');
}
