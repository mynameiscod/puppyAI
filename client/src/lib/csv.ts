/** Names come from the ad network. A leading = + - or @ would run as a formula in a spreadsheet. */
const cell = (v: string | number | null) => {
  const s = typeof v === 'string' && /^\s*[=+\-@]/.test(v) ? `'${v}` : String(v ?? '');
  return `"${s.replace(/"/g, '""')}"`;
};

export function downloadCsv(file: string, lines: (string | number | null)[][]) {
  // The mark at the start makes Excel read Telugu and Hindi names correctly.
  const url = URL.createObjectURL(new Blob([`\uFEFF${lines.map((l) => l.map(cell).join(',')).join('\r\n')}`], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = file;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
