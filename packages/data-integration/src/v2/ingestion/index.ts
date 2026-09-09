export { CsvParser, parseCsv, readSourceText } from "./parsers/csv-parser";
export { XlsxParser } from "./parsers/xlsx-parser";
export {
	defaultTableName,
	mapIngestedData,
	normalizeIdentifier,
	type InferredType,
	type MappedData,
} from "./schema-mapper";
import { ParserRegistry } from "../kernel/parsers";
import { CsvParser } from "./parsers/csv-parser";
import { XlsxParser } from "./parsers/xlsx-parser";

export function createDefaultParserRegistry(): ParserRegistry {
	const registry = new ParserRegistry();
	registry.register(new CsvParser());
	registry.register(new XlsxParser());
	return registry;
}
