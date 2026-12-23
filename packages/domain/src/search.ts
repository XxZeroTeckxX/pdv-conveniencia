// Busca por nome sem acento e sem diferenciar maiúsculas: "acucar" acha "Açúcar".

/** Texto sem acento, minúsculo e com espaços simples: o "nome de busca" guardado no banco. */
export function searchKey(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Palavras de uma busca (sem acento); a ordem não importa. */
export function searchTerms(query: string): string[] {
  const key = searchKey(query);
  return key === '' ? [] : [...new Set(key.split(' '))];
}
