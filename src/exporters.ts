import type { Sheet } from './blueprint';

export function download(name: string, data: Blob | string, type = 'application/octet-stream') {
  const blob = typeof data === 'string' ? new Blob([data], { type }) : data;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function slug(s: string) {
  return (s || 'house').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'house';
}

/** Vector PDF of all sheets (one sheet per page). */
export async function sheetsToPdf(sheets: Sheet[]): Promise<Blob> {
  const [{ jsPDF }] = await Promise.all([import('jspdf'), import('svg2pdf.js')]);
  const first = sheets[0];
  const doc = new jsPDF({ orientation: 'landscape', unit: 'in', format: [first.w, first.h] });
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-99999px;top:0;width:10px;height:10px;overflow:hidden';
  document.body.appendChild(host);
  try {
    for (let i = 0; i < sheets.length; i++) {
      const s = sheets[i];
      if (i > 0) doc.addPage([s.w, s.h], 'landscape');
      host.innerHTML = s.svg;
      const el = host.querySelector('svg') as SVGSVGElement;
      await doc.svg(el, { x: 0, y: 0, width: s.w, height: s.h });
    }
  } finally {
    host.remove();
  }
  return doc.output('blob');
}

/** Opens a print-ready window with one sheet per page. */
export function printSheets(sheets: Sheet[], title: string) {
  const s0 = sheets[0];
  const w = window.open('', '_blank');
  if (!w) {
    alert('Allow pop-ups to print the blueprint set.');
    return;
  }
  w.document.write(`<!doctype html><html><head><title>${title}</title><style>
    @page { size: ${s0.w}in ${s0.h}in; margin: 0; }
    html, body { margin: 0; padding: 0; background: #888; }
    .sheet { width: ${s0.w}in; height: ${s0.h}in; page-break-after: always; break-after: page; background: #fff; margin: 0 auto; }
    .sheet svg { width: 100%; height: 100%; display: block; }
    @media screen { .sheet { margin: 16px auto; box-shadow: 0 2px 12px rgba(0,0,0,.4); } }
  </style></head><body>${sheets.map((s) => `<div class="sheet">${s.svg}</div>`).join('')}
  <script>window.onload = () => setTimeout(() => window.print(), 300);<\/script></body></html>`);
  w.document.close();
}

/** Single self-contained HTML file with every sheet (vector). */
export function sheetsToHtml(sheets: Sheet[], title: string) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>
  body{margin:0;background:#555;font-family:system-ui} .sheet{background:#fff;margin:24px auto;box-shadow:0 2px 14px #0008;width:min(96vw,${sheets[0].w * 50}px)}
  .sheet svg{width:100%;height:auto;display:block} @page{size:${sheets[0].w}in ${sheets[0].h}in;margin:0}
  @media print{body{background:#fff}.sheet{margin:0;box-shadow:none;width:${sheets[0].w}in;height:${sheets[0].h}in;break-after:page}}
  </style></head><body>${sheets.map((s) => `<div class="sheet">${s.svg}</div>`).join('\n')}</body></html>`;
}
