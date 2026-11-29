import { qrMatrix, qrPath } from '../../../shared/qr.ts';
import { S } from '../strings.ts';

const NS = 'http://www.w3.org/2000/svg';

/** The link a receipt's QR code opens: this page's own address with the check route and the code. */
export const verifyUrl = (code: string): string =>
  `${location.origin}${location.pathname}#/verify/${encodeURIComponent(code)}`;

/**
 * The QR code for a receipt, drawn in the page from the code itself: no image is fetched and no service sees the
 * code. Always black on white with a four-module quiet zone, whatever the colour scheme, because scanners need it.
 */
export function qrSvg(code: string, label = S.verify.qrAlt): SVGSVGElement {
  const m = qrMatrix(verifyUrl(code));
  const size = m.length + 8;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('width', '176');
  svg.setAttribute('height', '176');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', label);
  svg.setAttribute('class', 'qr');
  svg.setAttribute('shape-rendering', 'crispEdges');
  const bg = document.createElementNS(NS, 'rect');
  bg.setAttribute('width', String(size));
  bg.setAttribute('height', String(size));
  bg.setAttribute('fill', '#ffffff');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', qrPath(m));
  path.setAttribute('transform', 'translate(4 4)');
  path.setAttribute('fill', '#000000');
  svg.append(bg, path);
  return svg;
}
