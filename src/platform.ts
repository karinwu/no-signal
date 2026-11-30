/** iPhone/iPad Safari, including iPads that report themselves as Macs. */
export const isIOS = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** Running as an installed Home Screen app rather than a browser tab. */
export const isInstalled = () =>
  window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

/**
 * iOS may delete a website's stored data after about 7 days without a visit, but not an
 * installed Home Screen app's. So on iOS a Strip Map can only be Saved from the installed app.
 */
export const canSaveHere = () => !isIOS() || isInstalled();
