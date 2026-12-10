/** Checkpoints separate bounded batches, not just promises in the same microtask queue. */
export function yieldToHost(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

/** Share a codec between synchronous in-memory callers and interactive vault reads. */
export function finish<T>(batches: Generator<void, T>): T {
	let step = batches.next();
	while (!step.done) step = batches.next();
	return step.value;
}

export async function finishCooperatively<T>(batches: Generator<void, T>): Promise<T> {
	let step = batches.next();
	while (!step.done) {
		await yieldToHost();
		step = batches.next();
	}
	return step.value;
}
