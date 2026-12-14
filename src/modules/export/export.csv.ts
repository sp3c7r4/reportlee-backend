/**
 * @info - A cell that starts with = + - or @ is a formula to a spreadsheet, and report text is
 * untrusted (export-reports D8). A leading quote makes it text. Tab and CR lead too.
 */
export const neutralise = (value: string): string =>
	/^[=+\-@\t\r]/.test(value) ? `'${value}` : value;

/** @info - RFC 4180: quote when a cell has a comma, a quote or a line break, and double the quotes. */
export const csvCell = (raw: unknown): string => {
	const text = neutralise(raw === null || raw === undefined ? "" : String(raw));
	return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export const toCsv = (
	columns: readonly string[],
	rows: readonly (readonly unknown[])[],
): string =>
	[columns, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n");
