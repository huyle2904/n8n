/**
 * Minimal RFC-4180 CSV parser & Rate Card loader (zero dependencies).
 */

export function parseCsv(csvText) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  const text = String(csvText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      if (row.some((cell) => cell.trim() !== '')) {
        rows.push(row);
      }
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.trim() !== '')) {
      rows.push(row);
    }
  }

  if (rows.length === 0) return [];
  const headers = rows[0].map((h) => h.trim());
  return rows.slice(1).map((cols) => {
    const obj = {};
    for (let c = 0; c < headers.length; c++) {
      obj[headers[c]] = (cols[c] ?? '').trim();
    }
    return obj;
  });
}

export function parseRateCardCsv(csvText) {
  const rawRows = parseCsv(csvText);
  return rawRows.map((r) => ({
    rate_card_id: r.rate_card_id,
    category: r.category,
    item_name: r.item_name,
    unit: r.unit,
    unit_price_vnd: Number(r.unit_price_vnd),
    vat_rate: Number(r.vat_rate || 0.08),
    description: r.description || '',
    keywords: r.keywords || '',
  }));
}

export function indexRateCard(rateCardItems) {
  const map = new Map();
  for (const item of rateCardItems) {
    if (item && item.rate_card_id) {
      map.set(item.rate_card_id.toUpperCase(), item);
    }
  }
  return map;
}
