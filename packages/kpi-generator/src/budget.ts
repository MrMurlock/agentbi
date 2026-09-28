/**
 * The run's LLM call budget.
 *
 * It used to be three closure locals inside `generateKPIs` and three closures
 * built beside them, which is a perfectly good way to hold a budget for one
 * function and an impossible way to hold one for **two**. A second exported
 * generator — Stage A, which proposes the domain catalogue the first one
 * consumes — cannot reach another function's locals, so the two could not have
 * shared a ceiling: Stage A would have spent its own and Stage B its own, and
 * `maxCalls: 30` would have meant 60.
 *
 * So the budget is an object, constructed once by whoever owns the run and
 * handed to every stage. What moved is the *holding*, not the arithmetic: a unit
 * is charged before a call and handed back if that call throws in transport, so
 * a transient 429 does not permanently spend one and is not mistaken for a
 * rejected candidate.
 */

/**
 * One run's ceiling on paid calls, shared by every stage of that run.
 *
 * The two counters are not interchangeable and the distinction is the whole
 * reason a transport failure is handled outside a retry ladder: a call that
 * throws was still made and still billed, so it belongs in `attempts` and not in
 * `spent`.
 */
export interface CallBudget {
	/** The hard cap for the whole run. Nothing above this is charged. */
	readonly max: number;
	/**
	 * Calls **charged**: made, less any handed back after one that failed in
	 * transport. This is what the cap governs and what `GenerateKPIsResult.llmCalls`
	 * reports.
	 */
	readonly spent: number;
	/**
	 * Calls **made**, including every one that failed in transport. This is the
	 * number to multiply by a per-call cost, and it is what
	 * `GenerateKPIsResult.llmAttempts` reports — so `spent - attempts` is always
	 * ≤ 0, the difference being calls that were made and failed.
	 */
	readonly attempts: number;
	/**
	 * Whether the cap has been reached. A **derived** value rather than a flag,
	 * because handing a call back genuinely un-exhausts the budget: a run whose
	 * last call failed in transport has budget again, and a sticky flag would keep
	 * truncating a run that has room to continue.
	 */
	readonly exhausted: boolean;
	/** Charge one call. Called immediately before the request is sent. */
	reserve(): void;
	/**
	 * Hand a charged call back, after one that failed in transport.
	 *
	 * This does **not** decrement `attempts`: the call happened, and a run that
	 * failed every call must still report what it cost.
	 */
	release(): void;
	/** Whether another call may be charged. */
	hasBudget(): boolean;
}

/**
 * A budget of `max` calls.
 *
 * `max` is a **hard cap**, not a target: nothing here raises it, and nothing
 * derives it from the size of the work. A ceiling derived from a data-dependent
 * domain count would make the cost of a run unbounded by anything the operator
 * set, which is the one property a call budget exists to have.
 */
export function createCallBudget(max: number): CallBudget {
	let spent = 0;
	let attempts = 0;
	return {
		get max() {
			return max;
		},
		get spent() {
			return spent;
		},
		get attempts() {
			return attempts;
		},
		get exhausted() {
			return spent >= max;
		},
		reserve() {
			spent += 1;
			attempts += 1;
		},
		release() {
			spent -= 1;
		},
		hasBudget() {
			return spent < max;
		},
	};
}
