// Pure SVG geometry for the server-rendered charts (no chart library, no client JS).

export type Series = { id: string; label: string; values: (number | null)[] };

export type LineChart = {
  width: number;
  height: number;
  plot: { left: number; right: number; top: number; bottom: number };
  lines: { id: string; label: string; d: string; points: { x: number; y: number; i: number; value: number }[] }[];
  yTicks: { y: number; value: number }[];
  xTicks: { x: number; i: number }[];
  ref: { y: number; value: number } | null;
};

/** 1, 2, 2.5, 5 × 10^k: a step that gives about `count` ticks over `span`. */
export function niceStep(span: number, count = 4): number {
  if (!(span > 0)) return 1;
  const raw = span / count;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const f = raw / pow;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * pow;
}

/**
 * Lines share one x (the index into `days`) and one y scale. A null value breaks the line (no
 * invented data); a lone point still gets a marker. `refValue` = a dashed "my price" line.
 */
export function buildLineChart(
  series: Series[],
  n: number,
  opts: { width?: number; height?: number; refValue?: number | null; xTickEvery?: number; step?: number } = {},
): LineChart {
  const width = opts.width ?? 720;
  const height = opts.height ?? 280;
  const plot = { left: 64, right: width - 16, top: 16, bottom: height - 28 };
  const all = series.flatMap((s) => s.values.filter((v): v is number => v != null));
  if (opts.refValue != null) all.push(opts.refValue);
  const lo0 = all.length ? Math.min(...all) : 0;
  const hi0 = all.length ? Math.max(...all) : 1;
  const step = opts.step ?? niceStep(Math.max(hi0 - lo0, hi0 * 0.1, 1));
  const flat = lo0 === hi0;
  const lo = Math.max(0, Math.floor(lo0 / step) * step - (flat ? step : 0));
  const hi = Math.ceil(hi0 / step) * step + (flat ? step : 0); // flat data: centered band

  const x = (i: number) => (n <= 1 ? (plot.left + plot.right) / 2 : plot.left + ((plot.right - plot.left) * i) / (n - 1));
  const y = (v: number) => plot.bottom - ((plot.bottom - plot.top) * (v - lo)) / (hi - lo);
  const r = (v: number) => Math.round(v * 10) / 10;

  const lines = series.map((s) => {
    let d = '';
    let pen = false;
    const points: LineChart['lines'][number]['points'] = [];
    s.values.forEach((v, i) => {
      if (v == null) {
        pen = false;
        return;
      }
      const px = r(x(i));
      const py = r(y(v));
      d += `${pen ? 'L' : 'M'}${px} ${py}`;
      pen = true;
      points.push({ x: px, y: py, i, value: v });
    });
    return { id: s.id, label: s.label, d, points };
  });

  const yTicks: LineChart['yTicks'] = [];
  for (let v = lo; v <= hi + step / 2; v += step) yTicks.push({ y: r(y(v)), value: v });
  const every = opts.xTickEvery ?? Math.max(1, Math.ceil(n / 6));
  const xTicks: LineChart['xTicks'] = [];
  for (let i = n - 1; i >= 0; i -= every) xTicks.unshift({ x: r(x(i)), i }); // always label the last day
  return { width, height, plot, lines, yTicks, xTicks, ref: opts.refValue != null ? { y: r(y(opts.refValue)), value: opts.refValue } : null };
}

/** Tiny line for the dashboard: polyline path with gaps for null days. */
export function sparkPath(values: (number | null)[], width = 96, height = 24): string {
  const nums = values.filter((v): v is number => v != null);
  if (!nums.length) return '';
  const lo = Math.min(...nums);
  const hi = Math.max(...nums);
  const pad = 2;
  const x = (i: number) => (values.length <= 1 ? width / 2 : pad + ((width - 2 * pad) * i) / (values.length - 1));
  const y = (v: number) => (hi === lo ? height / 2 : height - pad - ((height - 2 * pad) * (v - lo)) / (hi - lo));
  let d = '';
  let pen = false;
  values.forEach((v, i) => {
    if (v == null) return void (pen = false);
    d += `${pen ? 'L' : 'M'}${Math.round(x(i) * 10) / 10} ${Math.round(y(v) * 10) / 10}${pen ? '' : 'h0'}`; // h0: a lone point still shows
    pen = true;
  });
  return d;
}
