// A browser without a window, driven over a pipe: no debug port that anyone
// else could connect to, and it goes when this process does.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** `edge`, `chrome`, `webview2` (what the lab runs in), or the path of one. */
function executable(name) {
	const { ProgramFiles, 'ProgramFiles(x86)': x86 } = process.env;
	if (process.platform !== 'win32') return name === 'chrome' || name === 'edge' ? '/usr/bin/google-chrome' : name;
	if (name === 'edge') return `${x86}/Microsoft/Edge/Application/msedge.exe`;
	if (name === 'chrome') return `${ProgramFiles}/Google/Chrome/Application/chrome.exe`;
	if (name !== 'webview2') return name;
	const root = `${x86}/Microsoft/EdgeWebView/Application`;
	const versions = readdirSync(root).filter((d) => /^\d/.test(d));
	versions.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
	return `${root}/${versions.pop()}/msedgewebview2.exe`;
}

function alive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

/** Take the lock of a run that was killed. Of several that try at once, one gets it. */
function takeOver(lock) {
	const claim = `${lock}.claim`;
	try {
		writeFileSync(claim, '', { flag: 'wx' });
	} catch {
		return false;
	}
	try {
		const owner = Number(readFileSync(lock, 'utf8'));
		if (!owner || alive(owner)) return false;
		writeFileSync(lock, String(process.pid));
		return true;
	} catch {
		// Given back in the meantime.
		return false;
	} finally {
		rmSync(claim, { force: true });
	}
}

/** A profile no other run is using. Kept, because its cache of compiled shaders saves most of a run's time. */
function freeProfile(folder) {
	mkdirSync(folder, { recursive: true });
	for (let i = 0; ; i++) {
		const dir = join(folder, String(i));
		const lock = `${dir}.lock`;
		try {
			writeFileSync(lock, String(process.pid), { flag: 'wx' });
		} catch {
			if (!takeOver(lock)) continue;
		}
		return { dir, free: () => rmSync(lock, { force: true }) };
	}
}

export class Browser {
	#asked = 0;
	#waiting = new Map();
	#listeners = new Map();

	/** `angle` is what draws: `d3d11` as in the lab, `swiftshader` without a graphics card. */
	constructor({ name, angle, profiles }) {
		this.profile = freeProfile(profiles);
		const args = [
			'--headless=new',
			'--remote-debugging-pipe',
			`--user-data-dir=${this.profile.dir}`,
			'--no-first-run',
			'--no-default-browser-check',
			'--disable-extensions',
			'--disable-sync',
			'--disable-background-networking',
			'--disable-component-update',
			'--mute-audio',
			'--hide-scrollbars',
			'--force-device-scale-factor=1',
			'--ignore-gpu-blocklist',
			`--use-angle=${angle}`,
			...(angle === 'swiftshader' ? ['--enable-unsafe-swiftshader'] : []),
			'--disable-renderer-backgrounding',
			'--disable-background-timer-throttling',
			'about:blank'
		];
		this.process = spawn(executable(name), args, { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true });
		const [, , , to, from] = this.process.stdio;
		this.to = to;
		to.on('error', () => {});
		let rest = [];
		from.on('data', (data) => {
			for (let end; (end = data.indexOf(0)) >= 0; data = data.subarray(end + 1)) {
				this.#receive(JSON.parse(Buffer.concat([...rest, data.subarray(0, end)]).toString()));
				rest = [];
			}
			if (data.length) rest.push(data);
		});
		this.gone = new Promise((resolve) => {
			const end = (why) => {
				for (const { reject } of this.#waiting.values()) reject(new Error(`the browser went away (${why})`));
				this.#waiting.clear();
				resolve();
			};
			this.process.once('error', (e) => end(e.message));
			this.process.once('exit', end);
		});
	}

	#receive(message) {
		if (!message.id) return this.#listeners.get(message.sessionId)?.(message);
		const asked = this.#waiting.get(message.id);
		this.#waiting.delete(message.id);
		if (message.error) asked?.reject(new Error(message.error.message));
		else asked?.resolve(message.result);
	}

	send(method, params = {}, sessionId = undefined) {
		return new Promise((resolve, reject) => {
			this.#waiting.set(++this.#asked, { resolve, reject });
			this.to.write(`${JSON.stringify({ id: this.#asked, method, params, sessionId })}\0`);
		});
	}

	/** A page at `url`; what it prints is collected in `logs`. */
	async open(url, patience = 180_000) {
		const { targetId } = await this.send('Target.createTarget', { url: 'about:blank' });
		const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true });
		const send = (method, params) => this.send(method, params, sessionId);
		const logs = [];
		this.#listeners.set(sessionId, ({ method, params }) => {
			if (method === 'Runtime.exceptionThrown') {
				const { exception, text } = params.exceptionDetails;
				logs.push({ type: 'error', text: exception?.description ?? text });
			}
			if (method === 'Runtime.consoleAPICalled') logs.push({ type: params.type, text: params.args.map((a) => a.value ?? a.description).join(' ') });
		});
		await send('Runtime.enable');
		await send('Page.enable');
		await send('Page.navigate', { url });
		/** Run `fn` in the page, once its script has loaded, and return what it returns. */
		const run = async (fn, ...args) => {
			const ready = 'while (!globalThis.lab) await new Promise((r) => setTimeout(r, 5));';
			const expression = `(async () => { ${ready} return (${fn})(...${JSON.stringify(args)}); })()`;
			let timer;
			const late = new Promise((_, reject) => {
				const last = () => logs.slice(-3).map((l) => l.text).join(' | ');
				timer = setTimeout(() => reject(new Error(`no answer after ${patience / 1000} s; ${last()}`)), patience);
			});
			try {
				const { result, exceptionDetails: e } = await Promise.race([send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }), late]);
				if (e) throw new Error(e.exception?.description ?? e.text);
				return result.value;
			} finally {
				clearTimeout(timer);
			}
		};
		return { run, logs, send };
	}

	async close() {
		const late = setTimeout(() => this.process.kill(), 5000);
		this.send('Browser.close').catch(() => {});
		await this.gone;
		clearTimeout(late);
		this.profile.free();
	}
}
