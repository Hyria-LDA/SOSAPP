export function normalizeStockSearch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");
}

// imatch usa expressão regular; os símbolos do nome devem continuar literais.
export function stockSearchPattern(value: string): string {
  const normalized = normalizeStockSearch(value);
  return normalized.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
