import ExcelJS from 'exceljs';

/**
 * Reads the first worksheet of an XLSX file into string records, matching how the CSV export looks:
 * numbers become plain strings (no thousands separators), blanks become ''.
 */
export async function xlsxToRecords(buffer: Buffer): Promise<string[][]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  const ws = wb.worksheets[0];
  if (!ws) return [];
  const records: string[][] = [];
  ws.eachRow({ includeEmpty: true }, row => {
    const cells: string[] = [];
    for (let c = 1; c <= ws.columnCount; c++) cells.push(cellText(row.getCell(c).value));
    records[row.number - 1] = cells;
  });
  return Array.from(records, r => r ?? []);
}

function cellText(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return String(v);
  if (typeof v === 'string') return v;
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if ('result' in v && v.result !== undefined) return cellText(v.result as ExcelJS.CellValue); // formula
    if ('richText' in v) return v.richText.map(t => t.text).join('');
    if ('text' in v) return String(v.text); // hyperlink
  }
  return String(v);
}
