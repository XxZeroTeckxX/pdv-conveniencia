// Páginas das listas ("Mostrar mais"): o cursor é o id da última linha.

/**
 * Uma página e de onde continua. Pede uma linha a mais para saber se há outra página: com a
 * conta exata, o botão aparecia e não trazia nada.
 */
export function cursorPage<T extends { id: number }>(
  limit: number,
  list: (limit: number) => T[],
): { items: T[]; nextBeforeId: number | null } {
  const rows = list(limit + 1);
  const items = rows.slice(0, limit);
  return { items, nextBeforeId: rows.length > limit ? (items.at(-1)?.id ?? null) : null };
}
