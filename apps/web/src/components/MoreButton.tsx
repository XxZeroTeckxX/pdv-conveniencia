// O "Mostrar mais" no fim das listas.
export function MoreButton({ onMore, note }: { onMore: (() => void) | null; note?: string }) {
  if (onMore === null) return null;
  return (
    <div className="actions">
      <button type="button" onClick={onMore}>
        Mostrar mais
      </button>
      {note !== undefined && <span className="soft">{note}</span>}
    </div>
  );
}
