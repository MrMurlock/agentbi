export class DataIntegrationError extends Error {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = "DataIntegrationError";
	}
}

export class InitializationError extends DataIntegrationError {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = "InitializationError";
	}
}

export class IngestionError extends DataIntegrationError {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = "IngestionError";
	}
}

export class OperationError extends DataIntegrationError {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = "OperationError";
	}
}

export class ResolutionError extends DataIntegrationError {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = "ResolutionError";
	}
}

export class UnknownReferenceError extends ResolutionError {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = "UnknownReferenceError";
	}
}

export class MissingDependencyError extends ResolutionError {
	readonly missingId: string;

	constructor(message: string, missingId: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = "MissingDependencyError";
		this.missingId = missingId;
	}
}

export class ResourceError extends DataIntegrationError {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = "ResourceError";
	}
}
