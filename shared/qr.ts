import { encode } from 'uqr';

/**
 * A QR code made in the page (the `uqr` encoder, MIT, no network). Error correction M. The matrix is
 * `true` for a dark module and has no border; callers add the quiet zone.
 */
export function qrMatrix(text: string): boolean[][] {
  return encode(text, { ecc: 'M', border: 0 }).data;
}

/** One SVG path for all the dark modules, so the picture is small and sharp at any size. */
export function qrPath(matrix: boolean[][]): string {
  let d = '';
  matrix.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (!row[x]) {
        x += 1;
        continue;
      }
      let end = x;
      while (end < row.length && row[end]) end += 1;
      d += `M${x} ${y}h${end - x}v1h-${end - x}z`;
      x = end;
    }
  });
  return d;
}

/** Pixels for a test or a print path: scale each module, add the 4-module quiet zone, return RGBA. */
export function qrPixels(
  matrix: boolean[][],
  scale = 6,
): { data: Uint8ClampedArray; width: number; height: number } {
  const quiet = 4;
  const size = (matrix.length + quiet * 2) * scale;
  const data = new Uint8ClampedArray(size * size * 4).fill(255);
  matrix.forEach((row, my) =>
    row.forEach((dark, mx) => {
      if (!dark) return;
      for (let dy = 0; dy < scale; dy += 1)
        for (let dx = 0; dx < scale; dx += 1) {
          const px = (mx + quiet) * scale + dx;
          const py = (my + quiet) * scale + dy;
          const i = (py * size + px) * 4;
          data[i] = data[i + 1] = data[i + 2] = 0;
        }
    }),
  );
  return { data, width: size, height: size };
}
