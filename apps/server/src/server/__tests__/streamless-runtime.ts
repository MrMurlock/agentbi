/**
 * The offline runtime face for the suites that never stream: `buildApp`
 * narrows the optional `streamRun` at construction, so a stream-less suite
 * must still hand a face over — this one holds until a run (which never
 * happens) and fails loudly if it did.
 */

import type { RunEventSource } from "../app";

export const stubRuntime: RunEventSource = {
	streamRun: async function* (): AsyncGenerator<never> {
		throw new Error("this suite stream-less runtime was asked to run — it never should");
	},
};
