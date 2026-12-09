// Renders drawing primitives to a 2D canvas or to SVG markup.
import type { Prim } from './drawing';
import type { Vec2 } from './types';

/** Shortest signed sweep from a0 to a1 in (-PI, PI]. */
export function sweep(a0: number, a1: number) {
  let d = a1 - a0;
  while (d <= -Math.PI) d += Math.PI * 2;
  while (d > Math.PI) d -= Math.PI * 2;
  return d;
}

export interface CanvasView {
  scale: number; // px per inch
  ox: number;
  oy: number;
}

export function toScreen(view: CanvasView, p: Vec2): Vec2 {
  return { x: p.x * view.scale + view.ox, y: p.y * view.scale + view.oy };
}

export function drawPrimsCanvas(ctx: CanvasRenderingContext2D, prims: Prim[], view: CanvasView) {
  const k = view.scale;
  // pen widths are paper mm at 1/4" = 1'-0"; convert to px at the current zoom
  const pen = (w = 0.25) => Math.max(0.6, (w / 25.4) * 48 * k * 1.4);
  ctx.save();
  ctx.setTransform(ctx.getTransform().multiply(new DOMMatrix([k, 0, 0, k, view.ox, view.oy])));
  ctx.lineJoin = 'round';
  ctx.lineCap = 'butt';
  for (const p of prims) {
    ctx.setLineDash(p.dash ? p.dash.map((d) => d) : []);
    ctx.strokeStyle = p.stroke ?? '#000';
    ctx.lineWidth = pen(p.w) / k;
    switch (p.t) {
      case 'line':
        ctx.beginPath();
        ctx.moveTo(p.a.x, p.a.y);
        ctx.lineTo(p.b.x, p.b.y);
        ctx.stroke();
        break;
      case 'poly': {
        if (p.pts.length < 2) break;
        ctx.beginPath();
        ctx.moveTo(p.pts[0].x, p.pts[0].y);
        for (let i = 1; i < p.pts.length; i++) ctx.lineTo(p.pts[i].x, p.pts[i].y);
        if (p.closed) ctx.closePath();
        if (p.worldWidth) {
          ctx.globalAlpha = p.opacity ?? 1;
          ctx.lineWidth = p.worldWidth;
          ctx.lineCap = 'butt';
          ctx.stroke();
          ctx.globalAlpha = 1;
          break;
        }
        if (p.fill && p.fill !== 'none') {
          ctx.fillStyle = p.fill;
          ctx.fill();
        }
        if (p.stroke !== 'none') ctx.stroke();
        break;
      }
      case 'circle':
        ctx.beginPath();
        ctx.arc(p.c.x, p.c.y, p.r, 0, Math.PI * 2);
        if (p.fill && p.fill !== 'none') {
          ctx.fillStyle = p.fill;
          ctx.fill();
        }
        ctx.stroke();
        break;
      case 'arc': {
        const d = sweep(p.a0, p.a1);
        ctx.beginPath();
        ctx.arc(p.c.x, p.c.y, p.r, p.a0, p.a0 + d, d < 0);
        ctx.stroke();
        break;
      }
      case 'text': {
        const px = p.h * k;
        if (px < 4.5) break;
        ctx.save();
        ctx.translate(p.p.x, p.p.y);
        if (p.angle) ctx.rotate((p.angle * Math.PI) / 180);
        ctx.font = `${p.bold ? '600 ' : ''}${p.h}px "Helvetica Neue", Helvetica, Arial, sans-serif`;
        ctx.textAlign = p.anchor === 'middle' ? 'center' : p.anchor === 'end' ? 'right' : 'left';
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = p.fill ?? '#000';
        ctx.fillText(p.text, 0, 0);
        ctx.restore();
        break;
      }
    }
  }
  ctx.restore();
}

export function esc(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const f = (n: number) => (Math.round(n * 1000) / 1000).toString();

/**
 * SVG markup for prims in world (inch) coordinates. `paperPerWorld` is the
 * drawing scale (paper inches per world inch) so pen widths come out right.
 */
export function primsToSvg(prims: Prim[], paperPerWorld: number): string {
  const pen = (w = 0.25) => f(w / 25.4 / paperPerWorld);
  const out: string[] = [];
  for (const p of prims) {
    const dash = p.dash ? ` stroke-dasharray="${p.dash.map(f).join(' ')}"` : '';
    const stroke = `stroke="${p.stroke ?? '#000'}" stroke-width="${pen(p.w)}"${dash}`;
    switch (p.t) {
      case 'line':
        out.push(`<line x1="${f(p.a.x)}" y1="${f(p.a.y)}" x2="${f(p.b.x)}" y2="${f(p.b.y)}" ${stroke}/>`);
        break;
      case 'poly': {
        const pts = p.pts.map((q) => `${f(q.x)},${f(q.y)}`).join(' ');
        if (p.worldWidth) {
          out.push(
            `<polyline points="${pts}" fill="none" stroke="${p.stroke}" stroke-opacity="${p.opacity ?? 1}" stroke-width="${f(p.worldWidth)}" stroke-linejoin="round"/>`,
          );
          break;
        }
        const tag = p.closed ? 'polygon' : 'polyline';
        const fill = p.fill && p.fill !== 'none' ? p.fill : 'none';
        const st = p.stroke === 'none' ? 'stroke="none"' : stroke;
        out.push(`<${tag} points="${pts}" fill="${fill}" ${st} stroke-linejoin="round"/>`);
        break;
      }
      case 'circle':
        out.push(`<circle cx="${f(p.c.x)}" cy="${f(p.c.y)}" r="${f(p.r)}" fill="${p.fill && p.fill !== 'none' ? p.fill : 'none'}" ${stroke}/>`);
        break;
      case 'arc': {
        const d = sweep(p.a0, p.a1);
        const s = { x: p.c.x + p.r * Math.cos(p.a0), y: p.c.y + p.r * Math.sin(p.a0) };
        const e = { x: p.c.x + p.r * Math.cos(p.a0 + d), y: p.c.y + p.r * Math.sin(p.a0 + d) };
        out.push(
          `<path d="M${f(s.x)} ${f(s.y)} A${f(p.r)} ${f(p.r)} 0 0 ${d > 0 ? 1 : 0} ${f(e.x)} ${f(e.y)}" fill="none" ${stroke}/>`,
        );
        break;
      }
      case 'text': {
        const rot = p.angle ? ` transform="rotate(${f(p.angle)} ${f(p.p.x)} ${f(p.p.y)})"` : '';
        out.push(
          `<text x="${f(p.p.x)}" y="${f(p.p.y)}" font-size="${f(p.h)}" font-family="Helvetica, Arial, sans-serif"${p.bold ? ' font-weight="bold"' : ''} text-anchor="${p.anchor ?? 'start'}" fill="${p.fill ?? '#000'}"${rot}>${esc(p.text)}</text>`,
        );
        break;
      }
    }
  }
  return out.join('\n');
}
