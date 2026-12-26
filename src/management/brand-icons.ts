/**
 * Public IAMRouter brand icons served by both management handlers.
 * Embedded because the container image ships src/ without assets/. test/brand-icons.test.ts keeps
 * every entry byte-identical to assets/brand/.
 */
export interface BrandIcon {
  readonly contentType: string;
  readonly body: string | Uint8Array<ArrayBuffer>;
}

const png = (base64: string): BrandIcon => ({
  contentType: 'image/png',
  body: Uint8Array.from(Buffer.from(base64, 'base64')),
});

/** Small-size Handoff variant: full-pixel rails and a larger dot, on the obsidian tile. */
const faviconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128" fill="none" role="img" aria-labelledby="iamrouter-handoff-favicon-title">
  <title id="iamrouter-handoff-favicon-title">IAMRouter</title>
  <defs>
    <linearGradient id="iamrouter-handoff-favicon-bg" x1="64" y1="0" x2="64" y2="128" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#25262B"/>
      <stop offset="55%" stop-color="#18181C"/>
      <stop offset="100%" stop-color="#111114"/>
    </linearGradient>
    <linearGradient id="iamrouter-handoff-favicon-rim" x1="64" y1="0" x2="64" y2="128" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.14"/>
      <stop offset="40%" stop-color="#FFFFFF" stop-opacity="0.06"/>
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0.02"/>
    </linearGradient>
  </defs>
  <rect width="128" height="128" rx="28" fill="url(#iamrouter-handoff-favicon-bg)"/>
  <rect x="0.75" y="0.75" width="126.5" height="126.5" rx="27.25" stroke="url(#iamrouter-handoff-favicon-rim)" stroke-width="1.5"/>
  <path d="M32 64V96M96 32V64" stroke="#FFFFFF" stroke-width="16" stroke-linecap="round"/>
  <circle cx="64" cy="64" r="9.6" fill="#FF6A4D"/>
</svg>
`;

export const BRAND_ICONS: ReadonlyMap<string, BrandIcon> = new Map([
  ['/favicon.svg', { contentType: 'image/svg+xml; charset=utf-8', body: faviconSvg }],
  [
    '/favicon-16.png',
    png(
      'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAABpklEQVR42o2SMWsVQRSFvzs7awyxeSbgCoFUKogGRCSY1t8QMIWtnY2tlb3+BUkRiKSy8xeYZyEWooWCYCE8e4tEZ+cei53dtwkhcZrhY86de87cMcBurd994jk/lnTd3WszkMDMkIQBomN3T3Wsv1tlrz5/+vjCbt6+8zQd/XnpUpEN6jM5VBX1hfpZNZks7+Q2L0sOAqkTncfumQDXYtu2a+4OVg7P2Pf2dpGc7e1HYJBSeyV69gVJJash1yj7cd7YuFfcFH2whSgJ9wwYYmT3FO5Xr3ecmHMGyo3D63ddri5GAH4dtUP2sQMQUfLhcH//NQBbWw+5FAPvHtwAYP3tF363PnLgZTdiD5LY3Lw/7+CjAgl3Zzp9T0ppcBBCwJpmVb392ewnAE2zihk0F2sAZodpiNcvMwAj9llGDYs9MTv8O7yJO4x/qLsIAWJXrBPFfax58XHuPxPdFLo5w8HBlJRSmcpc3J+fZBC2stL8kLR2WsbzGOxrAHa6GF46O//LZryplpYWP0hWmdnE3S+HEEI3FcPdCSEwZqA141sIYdfMn/8D3nZizuDUgoYAAAAASUVORK5CYII=',
    ),
  ],
  [
    '/favicon-32.png',
    png(
      'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAADeklEQVR42sVXS2sbVxT+ztXVw4mdKo+6dki7UaRSLxJwGpGu1TixRQv+CaWLUujKzp9IjfEy9E+0hYSExPbC0JAQiElLofUoFEPBUuSoyMZ1NWPNOVnMI/OQHFeRnQvDp2++87j36J47M4TAKJWmT2/v1GeFuWhZ1gUReZ9ZoBQhisIC6nC/k651YjOhk78lE/rJ4OCZ+eXlnxpeTvJ+jF++8oXVsn4wTXNURBAeEjTtMA6mExHS6Uw1lUx+s7r6+LY/gUuXiuWWad5ptSx/VgIBgfzQEkjytvpAJoNUKv3l6urj21QqTZ+u1v76vdUyR147xzFYsn7oAwMD1Uz6vQuJkydPfPfv7u60iICI4CAggkPl7XZ7KJNWL3W7bRfZZoAIIuz8Y4wj4EC7bReVaZlF5yYDAggL+sGvX7uKpcV7WFq8h8nJax3t9/bMIuXzY2Lt7XXdOL3yxQd3kc+fBwBUKs8xMTEVs9dJDcXCgAjYLY+DEd6D7iUHgHz+fFd/DQFEBKBAeaIcPeidToMO/orZmZEjiuv89rxz8rC9CEM75RAQAHYm1hfsdBrG7QTKdncnu2Vjkb7w6Ohm7+4BpzF9xJv5qZRG6YMhAITlF1v4x5KIffxxEI3Htg3lHw4RnJq6jpWVZaysLKFcngzpSSI8/LyAhfEPsTB+Dr+UPnZWEvCP5e+SR8XK4+KNGzPI5XLI5XKYnZ0J6Z+dOYahpPaDn0hpfHrqWCzOvn+DtweYnT4WEaefXV4o5H3HQiEf0rctOxa8ZXPI3zAMXzMMIxbf48rrS+/q1sdB/WljB39s/edrf27t4mljJ+Q/NzePSuU5DKOCubn5WHzvorNnPxJmRvhpSKhW/w5NYGTkXEgXZlwdzQIQLNW2neM1qB8AtdbQwRXvV4GYToTF2lZ3/YDonoT/M3kfUTkvC/JOJsHMUMzybivQ8x7oEyr/6RQSBWtrr/t4bc2I6f3iiePHB78VkcHwe71gc/MlxsY+QaPRwM2b38MwKvt8B/TGifCChodH7zPzhNtZOErUOvlAAfTssDbYm5GfKcviW0olmoGbUaND4URoKpW6pZrN2joRvlZKHdnKiQhKJb6q1dbXFQDU69UfiVBWSm0cwco3iKhcr2/8jOgnbTabzaZSmRnbliuAXBSRYfRhEKGulPqViB5ZVmuh2Ww2PfEVnSgXezgJkFAAAAAASUVORK5CYII=',
    ),
  ],
  [
    '/apple-touch-icon.png',
    png(
      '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',
    ),
  ],
]);

/** Head links for every served icon. */
export const BRAND_ICON_LINKS =
  '<link rel="icon" type="image/svg+xml" href="/favicon.svg">' +
  '<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png">' +
  '<link rel="icon" type="image/png" sizes="16x16" href="/favicon-16.png">' +
  '<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">';
