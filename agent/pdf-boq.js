// A BOQ printed to PDF, turned back into an Excel workbook laid out as the PDF is (the user,
// 2026-12-11: "unable to convert PDF BOQ to EXCEL with exactly same as PDF").
//
// A tender's PDF BOQ used to go to the agent as page text only: the AI read it as a
// specification and the BOQ step made up lines from that ("Unpriced BOQ.pdf": 225 numbered lines
// came back as 54, every LT cable as "4 core 2.5 sqmm"). Here the page's own table is rebuilt:
// its ruled lines give the columns and rows (merged cells where a rule is missing), its text goes
// into the cells, numbers stay numbers, and fills, column widths and row heights follow the PDF.
// Each table becomes a sheet ("Summary", "PART-1 (Supply)", ...), so the agent reads every line
// as a client Excel BOQ and returns it priced in the same layout.
//
// Browser: PdfBoq.readPdf(pdfjsLib, bytes) -> pages; PdfBoq.isBoq(pages); PdfBoq.workbook(pages)
//          -> { bytes (xlsx), sheets: [{ name, rows }] }.
// Node (tests): the same pure functions on pages read elsewhere.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PdfBoq = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------- Reading a PDF page with pdf.js: text items, ruled lines and filled cells ----------

  /**
   * Every page as { width, height, items: [{ x, y, w, h, s }], hs: [{ y, x0, x1 }],
   * vs: [{ x, y0, y1 }], fills: [{ x0, y0, x1, y1, color }] }, in points from the top left.
   */
  async function readPdf(lib, bytes, maxPages = 60) {
    const doc = await lib.getDocument({ data: bytes, isEvalSupported: false }).promise;
    const pages = [];
    for (let p = 1; p <= Math.min(doc.numPages, maxPages); p++) pages.push(await readPage(lib, await doc.getPage(p)));
    return pages;
  }

  async function readPage(lib, page) {
    const vp = page.getViewport({ scale: 1 });
    const at = (x, y) => vp.convertToViewportPoint(x, y);
    const items = [];
    for (const it of (await page.getTextContent()).items) {
      const s = it.str || '';
      if (!s.trim()) continue;
      const [a, b, c, d, e, f] = it.transform;
      const size = Math.hypot(c, d) || Math.hypot(a, b) || 1;
      const len = Math.hypot(a, b) || 1;
      const p0 = at(e, f);
      const p1 = at(e + (it.width * a) / len, f + (it.width * b) / len);
      const top = at(e - (c / size) * size, f + (d / size) * size); // the top of the line
      const x = Math.min(p0[0], p1[0]);
      const yb = Math.max(p0[1], p1[1]);
      const h = Math.max(1, Math.abs(yb - top[1]) || size);
      items.push({ x, y: yb - h, w: Math.abs(p1[0] - p0[0]), h, s });
    }
    const { hs, vs, fills } = await rulesOf(lib, page, at);
    return { width: vp.width, height: vp.height, items, hs, vs, fills };
  }

  // The page's drawing operations: lines and thin rectangles become rules, filled rectangles fills.
  async function rulesOf(lib, page, at) {
    const OPS = lib.OPS;
    const ops = await page.getOperatorList();
    const hs = [];
    const vs = [];
    const fills = [];
    let ctm = [1, 0, 0, 1, 0, 0];
    const stack = [];
    let fill = '#000000';
    let path = []; // segments [x0, y0, x1, y1] and rectangles { r: [x, y, w, h] } in page units
    const mul = (m, n) => [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3], m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]];
    const pt = (x, y) => at(ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]);
    const line = (x0, y0, x1, y1) => {
      if (Math.abs(y1 - y0) < 0.6 && Math.abs(x1 - x0) > 1) hs.push({ y: (y0 + y1) / 2, x0: Math.min(x0, x1), x1: Math.max(x0, x1) });
      else if (Math.abs(x1 - x0) < 0.6 && Math.abs(y1 - y0) > 1) vs.push({ x: (x0 + x1) / 2, y0: Math.min(y0, y1), y1: Math.max(y0, y1) });
    };
    const box = (x0, y0, x1, y1, filled) => {
      const w = x1 - x0;
      const h = y1 - y0;
      if (h < 1.6 && w > 1) hs.push({ y: (y0 + y1) / 2, x0, x1 });
      else if (w < 1.6 && h > 1) vs.push({ x: (x0 + x1) / 2, y0, y1 });
      else if (filled) fills.push({ x0, y0, x1, y1, color: fill });
      else {
        line(x0, y0, x1, y0);
        line(x0, y1, x1, y1);
        line(x0, y0, x0, y1);
        line(x1, y0, x1, y1);
      }
    };
    const paint = (filled, stroked) => {
      for (const seg of path) {
        if (seg.r) {
          const [x, y, w, h] = seg.r;
          const a = pt(x, y);
          const b = pt(x + w, y + h);
          const x0 = Math.min(a[0], b[0]);
          const x1 = Math.max(a[0], b[0]);
          const y0 = Math.min(a[1], b[1]);
          const y1 = Math.max(a[1], b[1]);
          box(x0, y0, x1, y1, filled && !stroked);
        } else if (stroked || filled) {
          const a = pt(seg[0], seg[1]);
          const b = pt(seg[2], seg[3]);
          line(a[0], a[1], b[0], b[1]);
        }
      }
      path = [];
    };
    const PAINT = {
      [OPS.stroke]: [false, true],
      [OPS.closeStroke]: [false, true],
      [OPS.fill]: [true, false],
      [OPS.eoFill]: [true, false],
      [OPS.fillStroke]: [true, true],
      [OPS.eoFillStroke]: [true, true],
      [OPS.closeFillStroke]: [true, true],
      [OPS.closeEOFillStroke]: [true, true],
    };
    for (let i = 0; i < ops.fnArray.length; i++) {
      const fn = ops.fnArray[i];
      const args = ops.argsArray[i];
      if (fn === OPS.save) stack.push([ctm, fill]);
      else if (fn === OPS.restore) [ctm, fill] = stack.pop() || [ctm, fill];
      else if (fn === OPS.transform) ctm = mul(args, ctm);
      else if (fn === OPS.setFillRGBColor) fill = typeof args[0] === 'string' ? args[0] : `#${[...args].slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
      else if (fn === OPS.setFillGray) fill = typeof args[0] === 'string' ? args[0] : `#${Math.round(args[0] * 255).toString(16).padStart(2, '0').repeat(3)}`;
      else if (fn === OPS.constructPath) {
        const pops = args[0];
        const coords = args[1];
        let k = 0;
        let cx = 0;
        let cy = 0;
        for (const op of pops) {
          if (op === OPS.moveTo) [cx, cy] = [coords[k++], coords[k++]];
          else if (op === OPS.lineTo) {
            const nx = coords[k++];
            const ny = coords[k++];
            path.push([cx, cy, nx, ny]);
            [cx, cy] = [nx, ny];
          } else if (op === OPS.rectangle) path.push({ r: [coords[k++], coords[k++], coords[k++], coords[k++]] });
          else if (op === OPS.curveTo) k += 6;
          else if (op === OPS.curveTo2 || op === OPS.curveTo3) k += 4;
        }
      } else if (PAINT[fn]) paint(...PAINT[fn]);
      else if (fn === OPS.endPath) path = [];
    }
    return { hs, vs, fills };
  }

  // ---------- The page's grid ----------

  const near = (a, b, t) => Math.abs(a - b) <= t;
  /** Positions within `tol` of each other, merged (their mean). */
  function cluster(values, tol) {
    const out = [];
    for (const v of [...values].sort((a, b) => a - b)) {
      const last = out[out.length - 1];
      if (last && v - last.max <= tol) {
        last.sum += v;
        last.n++;
        last.max = v;
      } else out.push({ sum: v, n: 1, max: v });
    }
    return out.map((c) => c.sum / c.n);
  }
  const textOf = (items) => {
    const lines = [];
    for (const it of [...items].sort((a, b) => a.y + a.h / 2 - (b.y + b.h / 2) || a.x - b.x)) {
      const l = lines[lines.length - 1];
      if (l && near(l.cy, it.y + it.h / 2, Math.max(1.5, it.h * 0.45))) l.items.push(it);
      else lines.push({ cy: it.y + it.h / 2, items: [it] });
    }
    return lines
      .map((l) => l.items.sort((a, b) => a.x - b.x).map((i) => i.s).join(' '))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
  };
  const NUMBER = /^-?(\d{1,3}(,\d{2,3})+|\d+)(\.\d+)?$/;
  const valueOf = (s) => (NUMBER.test(s) && !/^0\d/.test(s) ? Number(s.replace(/,/g, '')) : s);

  /**
   * One page as a grid: { cols: [x...], rows: [{ y0, y1, cells: [{ c0, c1, text, align, fill }] }] }.
   * Rows between ruled lines; text above or below the rules makes rows of its own, one a line.
   */
  function grid(page) {
    const xs = cluster(page.vs.map((v) => v.x), 1.2);
    const ysAll = cluster(page.hs.map((h) => h.y), 1.0);
    if (xs.length < 3 || ysAll.length < 3) return null;
    const left = xs[0];
    const right = xs[xs.length - 1];
    // The ruled area is where the column rules run; rules above or below it (a title underlined)
    // leave their text as plain lines. Horizontal rules there that cross a column are row borders.
    const vTop = Math.min(...page.vs.map((v) => v.y0)) - 1;
    const vBottom = Math.max(...page.vs.map((v) => v.y1)) + 1;
    const ys = ysAll.filter((y) => y >= vTop && y <= vBottom && page.hs.some((h) => near(h.y, y, 1) && h.x1 - h.x0 > 3));
    if (ys.length < 3) return null;
    const top = ys[0];
    const bottom = ys[ys.length - 1];
    const colOf = (x) => {
      for (let c = 0; c < xs.length - 1; c++) if (x < xs[c + 1]) return c;
      return xs.length - 2;
    };
    const vAt = (x, y) => page.vs.some((v) => near(v.x, x, 1.2) && v.y0 - 1 <= y && v.y1 + 1 >= y);
    const hAt = (y, x) => page.hs.some((h) => near(h.y, y, 1) && h.x0 - 1 <= x && h.x1 + 1 >= x);
    const fillAt = (x, y) => {
      let f = null;
      for (const r of page.fills) if (r.x0 <= x && r.x1 >= x && r.y0 <= y && r.y1 >= y) f = r.color;
      return f && !/^#(fff|ffffff)$/i.test(f) ? f : null;
    };
    const rows = [];
    const lineRows = (items) => {
      const lines = [];
      for (const it of [...items].sort((a, b) => a.y - b.y || a.x - b.x)) {
        const l = lines[lines.length - 1];
        if (l && near(l.y, it.y, Math.max(1.5, it.h * 0.5))) l.items.push(it);
        else lines.push({ y: it.y, items: [it] });
      }
      return lines.map((l) => {
        const byCol = new Map();
        for (const it of l.items) {
          const c = it.x < left ? 0 : colOf(it.x + 0.5);
          byCol.set(c, [...(byCol.get(c) || []), it]);
        }
        const h = Math.max(...l.items.map((i) => i.h));
        return { y0: l.y, y1: l.y + h * 1.3, free: true, cells: [...byCol.entries()].map(([c, its]) => ({ c0: c, c1: c, r0: 0, text: textOf(its), align: 'left', size: h })) };
      });
    };
    const inBand = (it, y0, y1) => it.y + it.h / 2 >= y0 && it.y + it.h / 2 < y1;
    rows.push(...lineRows(page.items.filter((it) => it.y + it.h / 2 < top)));
    // Cells of each band: the rules present across the band's middle split it; a cell whose top
    // rule is missing continues the cell above (merged down).
    const bandStart = rows.length;
    const open = []; // per column: the cell above that may continue
    for (let r = 0; r < ys.length - 1; r++) {
      const y0 = ys[r];
      const y1 = ys[r + 1];
      if (y1 - y0 < 0.8) continue;
      const mid = (y0 + y1) / 2;
      const cuts = xs.map((x, i) => i === 0 || i === xs.length - 1 || vAt(x, mid));
      const row = { y0, y1, cells: [] };
      let c0 = 0;
      for (let c = 1; c < xs.length; c++) {
        if (!cuts[c]) continue;
        const cell = { c0, c1: c - 1, r0: rows.length, x0: xs[c0], x1: xs[c], items: [], fill: fillAt((xs[c0] + xs[c]) / 2, mid) };
        const cx = (cell.x0 + cell.x1) / 2;
        const above = open[c0];
        if (r > 0 && above && above.c0 === c0 && above.c1 === c - 1 && !hAt(y0, cx)) {
          above.rEnd = rows.length;
          row.cells.push({ ...cell, cont: above });
        } else {
          row.cells.push(cell);
          for (let k = c0; k < c; k++) open[k] = cell;
        }
        c0 = c;
      }
      rows.push(row);
    }
    // Text into cells.
    const cellAt = (r, it) => {
      const cx = it.x + Math.min(it.w, 2) / 2 + 0.5;
      return rows[r].cells.find((c) => cx >= c.x0 - 0.5 && cx < c.x1 + 0.5) || rows[r].cells.find((c) => it.x >= c.x0 - 1 && it.x < c.x1);
    };
    const placed = [];
    for (const it of page.items) {
      const cy = it.y + it.h / 2;
      if (cy < top || cy >= bottom) continue;
      const r = rows.findIndex((row, i) => i >= bandStart && cy >= row.y0 && cy < row.y1);
      if (r < 0) continue;
      const cell = cellAt(r, it);
      if (cell) placed.push({ it, r, cell });
    }
    // A cell's second line that the row's height cut off (Excel prints it, hidden, over the row
    // below: "Supply of Loading/Unloading & Lifter Equipments" / ":- Genie boom up to 8meter
    // height") lands in the next row by position. The page draws cell by cell, so a line drawn
    // between two parts of one row belongs to that row.
    for (let i = 1; i < placed.length - 1; i++) {
      const [a, p, b] = [placed[i - 1], placed[i], placed[i + 1]];
      if (a.r !== b.r || p.r <= a.r) continue;
      const cell = cellAt(a.r, p.it);
      if (cell) Object.assign(p, { r: a.r, cell });
    }
    for (const { it, cell } of placed) (cell.cont || cell).items.push(it);
    for (const row of rows.slice(bandStart)) {
      for (const cell of row.cells) {
        if (cell.cont) continue;
        cell.text = textOf(cell.items);
        cell.size = cell.items.length ? Math.max(...cell.items.map((i) => i.h)) : 0;
        if (cell.items.length) {
          const x0 = Math.min(...cell.items.map((i) => i.x));
          const x1 = Math.max(...cell.items.map((i) => i.x + i.w));
          const l = x0 - cell.x0;
          const rgt = cell.x1 - x1;
          cell.align = Math.abs(l - rgt) < Math.max(2, (cell.x1 - cell.x0) * 0.12) && l > 2 ? 'center' : rgt < l ? 'right' : 'left';
        }
      }
      row.cells = row.cells.filter((c) => !c.cont);
    }
    rows.push(...lineRows(page.items.filter((it) => it.y + it.h / 2 >= bottom)));
    return { cols: xs, rows, bandStart };
  }

  // ---------- Tables and sheets ----------

  const DESC = /description|particulars|item\s*details|name of (the )?item/i;
  const SNO = /^\s*(s\.?\s*no|sl\.?\s*no|sr\.?\s*no|item\s*no|no\.)/i;
  const QTYU = /\b(qty|quantity|uom|unit)\b/i;
  const PART = /\bpart\s*[-\u2013:]?\s*([ivx\d]+)\b[^|]{0,40}/i;

  /** Is the row a table header: a Description cell, and S.No, unit or quantity cells? */
  const isHeader = (row) => row.cells.some((c) => DESC.test(c.text || '') && (c.text || '').length < 60) && row.cells.some((c) => SNO.test(c.text || '') || QTYU.test(c.text || ''));
  const isData = (row) => row.cells.some((c) => typeof valueOf(c.text || '') === 'number');

  /** A page's tables: [{ name, rows: [row...] }], every row of the page in one of them. */
  function tablesOf(g, pageNo) {
    // Every row with a Description heading starts a table (a summary block too), so each sheet
    // has one header for the agent to read.
    const heads = g.rows.map((r, i) => (isHeader(r) || r.cells.some((c) => DESC.test(c.text || '') && (c.text || '').length < 60) ? i : -1)).filter((i) => i >= 0);
    if (!heads.length) return [{ name: `Page ${pageNo}`, rows: g.rows }];
    // Each table starts at the first row after the previous table's last numbered row; the
    // first one at the top of the page.
    const starts = [0];
    for (let k = 1; k < heads.length; k++) {
      let s = heads[k];
      while (s - 1 > heads[k - 1] && !isData(g.rows[s - 1])) s--;
      starts.push(s);
    }
    return starts.map((s, k) => {
      const rows = g.rows.slice(s, k + 1 < starts.length ? starts[k + 1] : g.rows.length);
      const title = rows.map((r) => r.cells.map((c) => c.text || '').join(' ')).find((t) => PART.test(t));
      const hasNo = g.rows[heads[k]].cells.some((c) => SNO.test(c.text || ''));
      const name = title ? PART.exec(title)[0].trim() : !hasNo && heads.length > 1 && k === 0 ? 'Summary' : `Page ${pageNo}${heads.length > 1 ? ` table ${k + 1}` : ''}`;
      return { name, rows };
    });
  }

  /** Is this PDF a BOQ, read as a table: a header row and at least 5 numbered rows. */
  function isBoq(pages) {
    let numbered = 0;
    let header = false;
    for (const p of pages) {
      const g = grid(p);
      if (!g) continue;
      for (const r of g.rows) {
        if (isHeader(r)) header = true;
        const first = r.cells.find((c) => c.text);
        if (header && first && /^\d{1,4}(\.\d{1,3})?$/.test(first.text) && r.cells.filter((c) => c.text).length >= 3) numbered++;
      }
    }
    return header && numbered >= 5;
  }

  // ---------- The workbook ----------

  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');
  const colName = (n) => {
    let s = '';
    for (n += 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    return s;
  };
  const safeSheet = (name, used) => {
    let n = String(name).replace(/[\[\]:*?/\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 31) || 'Sheet';
    let k = 2;
    const base = n;
    while (used.has(n.toLowerCase())) n = `${base.slice(0, 27)} (${k++})`;
    used.add(n.toLowerCase());
    return n;
  };

  /**
   * The workbook of the PDF's tables: { bytes, sheets: [{ name, rows: [[value]] }] }.
   * Each sheet keeps the PDF's columns (widths), rows (heights), merged cells, fills, borders and
   * alignment; text is scaled to a readable 9 pt.
   */
  function workbook(pages) {
    const sheets = [];
    const used = new Set();
    pages.forEach((p, i) => {
      const g = grid(p);
      if (!g) return;
      const sizes = p.items.map((it) => it.h).sort((a, b) => a - b);
      const scale = Math.min(2.5, Math.max(1, 9 / (sizes[Math.floor(sizes.length / 2)] || 9)));
      for (const t of tablesOf(g, i + 1)) {
        if (!t.rows.some((r) => r.cells.some((c) => c.text))) continue;
        sheets.push({ name: safeSheet(t.name, used), cols: g.cols, rows: t.rows, scale });
      }
    });
    const styles = new Map();
    const fills = [];
    const styleOf = (key) => {
      if (!styles.has(key)) styles.set(key, styles.size + 1);
      return styles.get(key);
    };
    const out = sheets.map((sh) => {
      const merges = [];
      const values = [];
      const xmlRows = sh.rows.map((row, r) => {
        const vals = [];
        const cells = row.cells
          .filter((c) => c.text || !row.free)
          .map((c) => {
            const v = c.text ? valueOf(c.text) : '';
            vals[c.c0] = v === '' ? null : v;
            const fill = c.fill ? (fills.includes(c.fill) ? fills.indexOf(c.fill) : fills.push(c.fill) - 1) : -1;
            const bold = !!c.fill || (typeof v === 'string' && v.length < 40 && (DESC.test(v) || SNO.test(v) || QTYU.test(v)));
            const size = Math.max(7, Math.min(16, Math.round((c.size || 0) * sh.scale) || 9));
            const s = styleOf(`${row.free ? 0 : 1}|${fill}|${bold ? 1 : 0}|${c.align || 'left'}|${size}`);
            const down = Math.min(sh.rows.length - 1 - r, Math.max(0, (c.rEnd ?? c.r0) - c.r0));
            if (c.c1 > c.c0 || down > 0) merges.push([c.c0, r, c.c1, r + down]);
            const ref = `${colName(c.c0)}${r + 1}`;
            const body = v === '' ? '' : typeof v === 'number' ? `<v>${v}</v>` : `<is><t xml:space="preserve">${esc(v)}</t></is>`;
            const extra = [];
            // A merged cell's other cells carry its borders and fill too.
            for (let cc = c.c0 + 1; cc <= c.c1; cc++) extra.push(`<c r="${colName(cc)}${r + 1}" s="${s}"/>`);
            return `<c r="${ref}" s="${s}"${typeof v === 'string' && v !== '' ? ' t="inlineStr"' : ''}>${body}</c>${extra.join('')}`;
          });
        values.push(Array.from(vals, (v) => (v === undefined ? null : v)));
        const ht = Math.max(9, Math.min(400, (row.y1 - row.y0) * sh.scale));
        return `<row r="${r + 1}" ht="${ht.toFixed(1)}" customHeight="1">${cells.join('')}</row>`;
      });
      const widths = sh.cols.slice(1).map((x, c) => ((x - sh.cols[c]) * sh.scale) / 5.6);
      const cols = widths.map((w, c) => `<col min="${c + 1}" max="${c + 1}" width="${Math.max(2, w).toFixed(2)}" customWidth="1"/>`).join('');
      const mergeXml = merges.length ? `<mergeCells count="${merges.length}">${merges.map(([c0, r0, c1, r1]) => `<mergeCell ref="${colName(c0)}${r0 + 1}:${colName(c1)}${r1 + 1}"/>`).join('')}</mergeCells>` : '';
      const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetViews><sheetView workbookViewId="0" zoomScale="100"/></sheetViews><sheetFormatPr defaultRowHeight="12"/><cols>${cols}</cols><sheetData>${xmlRows.join('')}</sheetData>${mergeXml}<pageMargins left="0.3" right="0.3" top="0.4" bottom="0.4" header="0.2" footer="0.2"/><pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>`;
      return { name: sh.name, xml, rows: values };
    });
    // Styles: one cell format per (bordered, fill, bold, alignment, size).
    const keys = [...styles.keys()];
    const sizes = [...new Set(keys.map((k) => k.split('|')[4]))];
    const fontIndex = (bold, size) => 1 + sizes.indexOf(size) * 2 + (bold ? 1 : 0);
    const fonts = ['<font><sz val="9"/><name val="Calibri"/></font>', ...sizes.flatMap((sz) => [`<font><sz val="${sz}"/><name val="Calibri"/></font>`, `<font><b/><sz val="${sz}"/><name val="Calibri"/></font>`])];
    const fillXml = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>', ...fills.map((f) => `<fill><patternFill patternType="solid"><fgColor rgb="FF${f.replace('#', '').toUpperCase().padStart(6, '0').slice(-6)}"/><bgColor indexed="64"/></patternFill></fill>`)];
    const xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>', ...keys.map((k) => {
      const [bordered, fill, bold, align, size] = k.split('|');
      const f = Number(fill);
      return `<xf numFmtId="0" fontId="${fontIndex(bold === '1', size)}" fillId="${f >= 0 ? f + 2 : 0}" borderId="${bordered === '1' ? 1 : 0}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="${align}" vertical="center" wrapText="${bordered === '1' ? 1 : 0}"/></xf>`;
    })];
    const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fillXml.length}">${fillXml.join('')}</fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color rgb="FF000000"/></left><right style="thin"><color rgb="FF000000"/></right><top style="thin"><color rgb="FF000000"/></top><bottom style="thin"><color rgb="FF000000"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
    const files = {
      '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${out.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`,
      '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
      'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${out.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
      'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${out.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${out.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
      'xl/styles.xml': stylesXml,
    };
    out.forEach((s, i) => (files[`xl/worksheets/sheet${i + 1}.xml`] = s.xml));
    return { bytes: zip(files), sheets: out.map((s) => ({ name: s.name, rows: s.rows })) };
  }

  // A zip of stored (uncompressed) files.
  const CRC = (() => {
    const t = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c;
    }
    return t;
  })();
  const crc32 = (u8) => {
    let c = -1;
    for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  };
  function zip(files) {
    const enc = new TextEncoder();
    const parts = [];
    const central = [];
    let offset = 0;
    for (const [name, text] of Object.entries(files)) {
      const data = enc.encode(text);
      const n = enc.encode(name);
      const crc = crc32(data);
      const head = new Uint8Array(30 + n.length);
      const dv = new DataView(head.buffer);
      dv.setUint32(0, 0x04034b50, true);
      dv.setUint16(4, 20, true);
      dv.setUint16(8, 0, true);
      dv.setUint32(14, crc, true);
      dv.setUint32(18, data.length, true);
      dv.setUint32(22, data.length, true);
      dv.setUint16(26, n.length, true);
      head.set(n, 30);
      const cen = new Uint8Array(46 + n.length);
      const cv = new DataView(cen.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, n.length, true);
      cv.setUint32(42, offset, true);
      cen.set(n, 46);
      parts.push(head, data);
      central.push(cen);
      offset += head.length + data.length;
    }
    const size = central.reduce((s, c) => s + c.length, 0);
    const end = new Uint8Array(22);
    const ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, central.length, true);
    ev.setUint16(10, central.length, true);
    ev.setUint32(12, size, true);
    ev.setUint32(16, offset, true);
    const all = new Uint8Array(offset + size + 22);
    let p = 0;
    for (const x of [...parts, ...central, end]) {
      all.set(x, p);
      p += x.length;
    }
    return all;
  }

  return { readPdf, grid, tablesOf, isBoq, workbook };
});
