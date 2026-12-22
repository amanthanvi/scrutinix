/**
 * The same lighthouse silhouette at every size, from the browser tab to
 * the share card. Open gaps form the lantern and the stripe on the tower.
 * Keep this dependency-free so the icon generator can import it directly.
 */
export const MARK_SIZE = 40;
export const LIGHTHOUSE_PATH =
  "M18.5 4V2a1.5 1.5 0 0 1 3 0v2l7 5v1H11.5V9z" +
  "M13.5 11.5h3v6h7v-6h3v6h3v3h-19v-3h3z" +
  "M13.5 22H26l.5 3.5-14 5zM12 34l15-5.5 1.5 7H31v3H9v-3h2.7z" +
  "M1 10l9 3v2L1 17zm38 0-9 3v2l9 2z";

/** A white tower on blue keeps its shape against either browser theme. */
export function iconSvg({ size = 512 }: { size?: number } = {}): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 50 50"><rect width="50" height="50" rx="11" fill="#1254c4"/><path fill="white" transform="translate(5 5)" d="${LIGHTHOUSE_PATH}"/></svg>`;
}
