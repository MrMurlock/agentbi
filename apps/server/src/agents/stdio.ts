/**
 * The real IO binding: readline over stdin, lines to stdout and stderr.
 *
 * Exists so the loop (`repl.ts`, injected IO, test-driveable) and the process
 * plumbing (this file, `process.stdin`/`stdout`/`stderr`) are different files:
 * a test that drives the loop never touches streams, and production never
 * re-implements the loop. The readline interface is closed when the loop is
 * done (`closeIo`) so an interactive session cannot leave a dangling reader
 * holding the process open after `runRepl` returned its exit code.
 */

import { createInterface } from "node:readline";
import type { ReplIo } from "./repl";

export interface StdIo {
	io: ReplIo;
	/** Release the readline reader; called by main after `runRepl` returns. */
	closeIo(): void;
}

export function stdIo(): StdIo {
	const read = createInterface({ input: process.stdin });
	return {
		io: {
			read,
			write: (line: string) => process.stdout.write(`${line}\n`),
			error: (line: string) => process.stderr.write(`${line}\n`),
		},
		closeIo: () => read.close(),
	};
}
