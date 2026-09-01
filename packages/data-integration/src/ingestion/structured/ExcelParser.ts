import * as XLSX from "xlsx";
import type { StructuredSource } from "@/types";

export class ExcelParser {
	async parse(source: StructuredSource): Promise<Record<string, unknown>[]> {
		let workbook: XLSX.WorkBook;

		if (source.content) {
			const buffer = Buffer.isBuffer(source.content) 
				? source.content 
				: Buffer.from(source.content);
			workbook = XLSX.read(buffer, { type: "buffer" });
		} else {
			workbook = XLSX.readFile(source.path);
		}

		const sheetName = source.sheet || workbook.SheetNames[0]!;
		const worksheet = workbook.Sheets[sheetName];
		
		if (!worksheet) {
			throw new Error(`Sheet "${sheetName}" not found in workbook`);
		}

		const jsonData = XLSX.utils.sheet_to_json(worksheet, {
			defval: null,
			blankrows: false,
		});

		return jsonData as Record<string, unknown>[];
	}

	async getSheetNames(source: StructuredSource): Promise<string[]> {
		let workbook: XLSX.WorkBook;

		if (source.content) {
			const buffer = Buffer.isBuffer(source.content) 
				? source.content 
				: Buffer.from(source.content);
			workbook = XLSX.read(buffer, { type: "buffer" });
		} else {
			workbook = XLSX.readFile(source.path);
		}

		return workbook.SheetNames;
	}

	async getSheetStructure(source: StructuredSource, sheetName?: string): Promise<{
		columns: string[];
		rowCount: number;
	}> {
		const data = await this.parse({ ...source, sheet: sheetName });
		
		if (data.length === 0) {
			return { columns: [], rowCount: 0 };
		}

		const columns = Object.keys(data[0]!);
		return { columns, rowCount: data.length };
	}
}