import { Plus } from "@phosphor-icons/react";

export function PlayerSearchEmpty({ name, onAdd, disabled }: {
  name: string;
  onAdd?: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="player-search-empty">
      <p role="status">No players found.</p>
      {onAdd && (
        <button type="button" className="secondary full" disabled={disabled} onClick={onAdd}>
          <Plus size={18} aria-hidden="true" />
          <span>Add “{name}”</span>
        </button>
      )}
    </div>
  );
}
