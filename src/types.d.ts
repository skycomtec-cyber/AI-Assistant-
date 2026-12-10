import type { SkyApi } from '../electron/apiTypes';

export {};

declare global {
  // The bridge contract lives in electron/apiTypes.ts, so the preload and the
  // window read the same type.
  type AppInfo = import('../electron/apiTypes').AppInfo;
  type WhisperServerStatus = import('../electron/apiTypes').WhisperServerStatus;

  interface Window {
    sky: SkyApi;
  }
}
