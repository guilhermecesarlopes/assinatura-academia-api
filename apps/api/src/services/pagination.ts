// Cursor opaco para o cliente. Hoje guarda só a posição na lista ordenada; o formato pode mudar
// sem quebrar o contrato, porque o cliente só devolve o que recebeu. Sem dependência de HTTP.

export const MAX_OFFSET = 1000;

export const encodeOffsetCursor = (offset: number): string =>
  btoa(JSON.stringify({ o: offset })).replace(/=+$/, '');

// null = cursor inválido (a rota responde 400).
export const decodeOffsetCursor = (cursor: string | undefined): number | null => {
  if (cursor === undefined) return 0;
  try {
    const parsed: unknown = JSON.parse(atob(cursor));
    if (typeof parsed !== 'object' || parsed === null || !('o' in parsed)) return null;
    const { o } = parsed;
    return typeof o === 'number' && Number.isInteger(o) && o >= 0 && o <= MAX_OFFSET ? o : null;
  } catch {
    return null;
  }
};
