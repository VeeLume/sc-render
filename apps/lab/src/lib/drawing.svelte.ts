/** What a page's view is up to: drawing or not, what went wrong, and the log. */
export class Drawing {
	busy = $state(false);
	error = $state<string | null>(null);
	/** What the last change did beyond what was asked. */
	notice = $state<string | null>(null);
	log = $state<string[]>([]);
	private request = 0;

	/**
	 * Runs `task`, which asks `current()` after every wait: once something
	 * newer runs, its results no longer count.
	 */
	async run(task: (current: () => boolean) => Promise<void>) {
		const mine = ++this.request;
		const current = () => mine === this.request;
		this.busy = true;
		this.error = this.notice = null;
		try {
			await task(current);
		} catch (e) {
			if (current()) this.fail(e);
		} finally {
			if (current()) this.busy = false;
		}
	}

	fail(e: unknown) {
		this.error = e instanceof Error ? e.message : String(e);
	}
}

/** A command's answer, or its error thrown. */
export async function answer<T>(result: Promise<{ status: 'ok'; data: T } | { status: 'error'; error: string }>): Promise<T> {
	const r = await result;
	if (r.status === 'error') throw new Error(r.error);
	return r.data;
}
