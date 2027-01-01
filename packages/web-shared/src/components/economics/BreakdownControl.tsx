// SPDX-License-Identifier: Apache-2.0
/**
 * A segmented control for choosing how one money statement is cut.
 *
 * ⭐ **Shared rather than local, so "By Source" and "By Work" mean the same thing wherever a
 * creator meets them.** The lifetime ledger is the first surface to ask the question; the
 * cycle view will ask it next, and two hand-built controls would drift in wording and shape
 * the moment one of them changed.
 *
 * It is a plain group of pressed buttons rather than a tablist: the control selects which
 * table is shown, and `aria-pressed` states the selection without promising the keyboard
 * behavior a real tablist owes its users.
 */
export interface BreakdownOption<T extends string> {
	value: T;
	label: string;
}

export function BreakdownControl<T extends string>({
	label,
	options,
	value,
	onChange,
}: {
	/** The question the control answers, read by assistive technology. */
	label: string;
	options: readonly BreakdownOption<T>[];
	value: T;
	onChange: (value: T) => void;
}) {
	return (
		<fieldset className="join m-0 w-fit min-w-0 border-0 p-0">
			<legend className="sr-only">{label}</legend>
			{options.map((option) => (
				<button
					key={option.value}
					type="button"
					aria-pressed={option.value === value}
					onClick={() => onChange(option.value)}
					className={`btn btn-sm join-item ${option.value === value ? "btn-primary" : "btn-outline"}`}
				>
					{option.label}
				</button>
			))}
		</fieldset>
	);
}
