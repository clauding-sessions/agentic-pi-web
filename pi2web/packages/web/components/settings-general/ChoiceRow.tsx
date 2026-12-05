// A setting chosen among a few named options: a row with its label and one
// segmented radio group (Settings › General).
export function ChoiceRow<V extends string>({ label, name, value, options, disabled = false, describedBy, onChange }: {
  label: string;
  /** The radio group's name, unique on the page. */
  name: string;
  value: V | null;
  options: readonly { value: V; label: string }[];
  disabled?: boolean;
  describedBy?: string;
  onChange: (value: V) => void;
}) {
  return (
    <div className="settings-chat-option settings-chat-switch-option" role="radiogroup" aria-label={label} aria-describedby={describedBy}>
      <span>{label}</span>
      <div className="settings-send-mode-options">
        {options.map((option) => (
          <label key={option.value} className="settings-send-mode-option">
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              disabled={disabled}
              onChange={() => onChange(option.value)}
              className="sr-only"
            />
            <span className="settings-send-mode-label">{option.label}</span>
          </label>
        ))}
      </div>
    </div>
  );
}
