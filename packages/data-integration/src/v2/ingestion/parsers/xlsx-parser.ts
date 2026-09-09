import * as XLSX from "xlsx";
import { IngestionError } from "../../kernel/errors";
import type { StructuredParser } from "../../kernel/parsers";
import type { StructuredSource } from "../../kernel/types";

async function readWorkbook(source: StructuredSource): Promise<XLSX.WorkBook> {
	if (source.path === undefined || source.path === "") {
		throw new IngestionError(`Excel source of type "${source.type}" requires "path"`);
	}
	let buffer: ArrayBuffer;
	try {
		buffer = await Bun.file(source.path).arrayBuffer();
	} catch (error) {
		throw new IngestionError(`Failed to read Excel file "${source.path}"`, { cause: error });
	}
	try {
		return XLSX.read(buffer, { type: "array" });
	} catch (error) {
		throw new IngestionError(`Failed to parse Excel file "${source.path}"`, { cause: error });
	}
}

export class XlsxParser implements StructuredParser {
	readonly sourceTypes = ["xlsx", "xls"] as const;

	async parse(source: StructuredSource): Promise<Record<string, unknown>[]> {
		const workbook = await readWorkbook(source);
		const sheetName = source.sheet ?? workbook.SheetNames[0];
		if (!sheetName) {
			throw new IngestionError("Excel workbook has no sheets");
		}
		const sheet = workbook.Sheets[sheetName];
		if (!sheet) {
			throw new IngestionError(`Sheet "${sheetName}" not found in workbook`);
		}
		return XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: null, raw: true });
	}

	async sheets(source: StructuredSource): Promise<string[]> {
		const workbook = await readWorkbook(source);
		return workbook.SheetNames;
	}
}
