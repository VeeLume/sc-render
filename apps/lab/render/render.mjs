// Pictures of the renderer without the lab and without a window.
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { Browser } from './browser.mjs';

const USAGE = `render.mjs shot '<case>' <out.png>        one picture; the case as JSON, see "Case" in src/lib/checks/draw.ts
render.mjs views '<case>' <out.png>       a figure's case from all sides and close up; also '<cases>' <folder>, one for each
render.mjs clip '<case>' <out.webp>      a figure's animations as a file; the case has a "clip"
render.mjs run <cases> [<folder>]        every case of cases/<cases>.json or of a file
render.mjs check [<folder>]              made-up spheres, one per kind of material: no game needed
render.mjs find '<words>, <words>' [<out.png>]  what the game has, to choose from: animations and items with these words
render.mjs clothes <kind> ['<words>'] [<out.png>]  what there is of hats, jackets, shoes ... worn by a figure; words as in "red bomber"
render.mjs poses ['<words>'] [<out.png>]  the kinds of poses the game's animations have, or those --like or --near something
render.mjs script <file.mjs> [...]       its default export gets { run, send, logs, args }; run(fn, ...) runs in the page

--against <commit or folder>             run, check: compare with that commit's renderer, or with pictures made before
--of <commit>                            draw with that commit's renderer instead of this tree's, to time both alone
--tolerance <n>                          how far apart of 255 still counts as equal (2)
--browser edge|chrome|webview2|<path>    (edge)
--angle d3d11|swiftshader                swiftshader draws without a graphics card (d3d11)
--limit <n>  --page <n>                  find, clothes, poses: this many (12, 48, 32); clothes, poses: the next ones
--each                                   find, clothes: variants one by one, not as one
--only motions|items                     find
--body Male  --figure character          find, clothes, poses: the player's own instead of a mannequin
--with '<item>, <item>'                  clothes, poses: what the figure wears besides
--like '<case>'  --by arms|legs|upper    poses: the nearest to the case's pose, or to that part of it
--near 'right hand, face; ...'           poses: these within 0.18 m of each other, or as many as a third word says; or 'floor'
--release                                Rust as a host ships it, to judge its times

A commit's scenes come from this tree's Rust code: to compare that, make the pictures before the change.`;

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../..');
const PACKAGE = join(REPO, 'packages/sc-render');
/** Ignored by git: what is drawn is the game's. */
const WORK = join(REPO, 'target/render');
const PAGES = join(WORK, 'pages');

const args = process.argv.slice(2);
function option(name, fallback) {
	const i = args.indexOf(`--${name}`);
	return i < 0 ? fallback : args.splice(i, 2)[1];
}
const against = option('against');
const of = option('of');
const tolerance = Number(option('tolerance', 2));
const browserName = option('browser', 'edge');
const angle = option('angle', 'd3d11');
const release = args.includes('--release') && args.splice(args.indexOf('--release'), 1).length > 0;
const limit = Number(option('limit')) || undefined;
const page_ = Number(option('page', 1));
const like = option('like');
const near = option('near');
const by = option('by');
const beside = option('with', '').split(',').map((w) => w.trim()).filter(Boolean);
const only = option('only');
const bodyOf = option('body', 'Female');
const figure = option('figure', 'mannequin');
const each = args.includes('--each') && args.splice(args.indexOf('--each'), 1).length > 0;
const [verb, ...rest] = args;

/** The page with the package's source of `commit`, or of the working tree. */
async function bundle(commit) {
	const id = commit ? git('rev-parse', '--short', `${commit}^{commit}`).trim() : `work-${process.pid}`;
	const out = join(PAGES, id);
	mkdirSync(out, { recursive: true });
	let source = join(PACKAGE, 'src');
	if (commit) {
		source = join(out, 'src');
		if (!existsSync(source)) {
			git('archive', '--format=tar', '-o', join(out, 'src.tar'), `${id}:packages/sc-render`, 'src');
			execFileSync('tar', ['-xf', 'src.tar'], { cwd: out });
		}
		if (!readFileSync(join(source, 'cell.ts'), 'utf8').includes('setView(')) throw new Error(`${id} is too old: its views cannot be held still`);
	}
	await build({
		entryPoints: [join(HERE, 'page/main.ts')],
		outfile: join(out, 'main.js'),
		bundle: true,
		format: 'iife',
		target: 'es2022',
		sourcemap: 'inline',
		logLevel: 'error',
		nodePaths: [join(PACKAGE, 'node_modules'), join(HERE, '../node_modules')],
		plugins: [{ name: 'package', setup: (b) => b.onResolve({ filter: /^@veelume\/sc-render$/ }, () => ({ path: join(source, 'index.ts') })) }]
	});
	writeFileSync(join(out, 'index.html'), '<!doctype html><meta charset="utf-8"><style>body { margin: 0 }</style><body><script src="main.js"></script>');
	return id;
}

function git(...a) {
	return execFileSync('git', ['-C', REPO, ...a], { encoding: 'utf8' });
}

/** Runs from a copy, so that Rust code can be built again while pictures are drawn. */
function copyOf(executable) {
	const copies = join(WORK, 'server');
	const version = String(Math.round(statSync(executable).mtimeMs));
	const copy = join(copies, version, basename(executable));
	if (existsSync(copy)) return copy;
	mkdirSync(dirname(copy), { recursive: true });
	for (const old of readdirSync(copies)) {
		if (old === version) continue;
		try {
			rmSync(join(copies, old), { recursive: true });
		} catch {
			// Another run uses it.
		}
	}
	cpSync(executable, copy, { preserveTimestamps: true });
	return copy;
}

/** Build and start `lab-serve`. It ends when its stdin does, however this process goes. */
async function serve() {
	const cargo = spawn('cargo', ['build', '-q', '-p', 'lab-serve', ...(release ? ['--release'] : []), '--message-format=json-render-diagnostics'], { cwd: REPO, stdio: ['ignore', 'pipe', 'inherit'] });
	let built = '';
	cargo.stdout.on('data', (d) => (built += d));
	const code = await new Promise((yes, no) => cargo.once('error', no).once('close', yes));
	if (code) throw new Error('lab-serve does not build');
	const messages = built.trim().split('\n').map((l) => JSON.parse(l));
	const { executable } = messages.find((m) => m.executable && m.target.name === 'lab-serve');
	const child = spawn(copyOf(executable), [PAGES, join(WORK, 'cache')], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
	child.stdin.on('error', () => {});
	const first = await new Promise((yes, no) => {
		let text = '';
		child.once('error', no);
		child.once('exit', (c) => no(new Error(`lab-serve ended (${c})`)));
		child.stdout.on('data', (d) => (text += d).includes('\n') && yes(text));
	});
	const { port, token } = JSON.parse(first);
	return { base: `http://127.0.0.1:${port}/${token}/page`, close: () => child.stdin.end() };
}

/** Draw every case; one that breaks does not take the others with it. */
async function draw(page, cases, how = 'shot') {
	const shots = [];
	for (const k of cases) {
		const from = page.logs.length;
		const shot = await page.run((k, how) => lab[how](k), k, how).catch((e) => ({ errors: [e.message.split('\n')[0]] }));
		for (const l of page.logs.slice(from)) if (l.type === 'error') shot.errors.push(l.text.slice(0, 600));
		shots.push(shot);
	}
	return shots;
}

function describe({ skipped, size, ms, stats, frame, errors }) {
	if (skipped) return `skipped: ${skipped}`;
	const cost = stats && `${size.join('x')}, ${ms} ms, ${stats.draws} draws, ${(stats.triangles / 1e6).toFixed(2)} M triangles, exposure ${stats.exposure.toFixed(3)}`;
	return [cost, frame && `frame ${frame.median} ms, ${frame.worst} at worst`, ...errors.map((e) => `ERROR ${e}`)].filter(Boolean).join(', ');
}

/** What a picture does not show of its pose. */
function tell({ notes = [] }) {
	for (const n of notes) console.log(`  > ${n}`);
}

/** The cases of a file, or of one in `cases` by its name. */
function casesOf(name) {
	const file = existsSync(name) ? name : join(HERE, 'cases', `${name}.json`);
	return JSON.parse(readFileSync(file, 'utf8'));
}

const bytes = (png) => Buffer.from(png, 'base64');

async function runCases(browser, page, address, cases, folder) {
	mkdirSync(folder, { recursive: true });
	const names = await page.run((cases) => cases.map(lab.nameOf), cases);
	const pictures = against && existsSync(against) && names.map((n) => join(against, `${n}.png`));
	const older = against && !pictures && browser.open(await address(against));
	const [shots, before] = await Promise.all([
		draw(page, cases),
		pictures ? pictures.map((f) => (existsSync(f) ? { png: readFileSync(f, 'base64') } : {})) : older ? older.then((p) => draw(p, cases)) : []
	]);
	const cells = [];
	let failed = 0;
	for (const [i, shot] of shots.entries()) {
		let verdict = '';
		let bad = shot.errors?.length > 0;
		if (shot.png) {
			writeFileSync(join(folder, `${names[i]}.png`), bytes(shot.png));
			cells.push({ label: names[i], png: shot.png });
			const old = before[i]?.png;
			if (old) {
				const d = await page.run((a, b, t) => lab.diff(a, b, t), old, shot.png, tolerance);
				verdict = d.same ? 'same' : `${d.equal ? 'equal' : 'DIFFERS'}: ${d.over} % of pixels by more than ${tolerance}, at most ${d.max}`;
				if (d.sizes) verdict = `DIFFERS in size: ${d.sizes}`;
				bad ||= !d.equal;
				cells.push({ label: 'before', png: old }, { label: 'difference, 8 times', png: d.picture });
			} else if (against) {
				verdict = `nothing to compare with${before[i]?.errors ? `: ${before[i].errors[0]}` : ''}`;
				bad = true;
				cells.push({ label: 'nothing before' }, { label: '' });
			}
		}
		if (bad) failed++;
		console.log([names[i].padEnd(42), describe(shot), verdict].filter(Boolean).join('  '));
		tell(shot);
	}
	if (cells.length) writeFileSync(join(folder, 'sheet.png'), bytes(await page.run((c, n) => lab.sheet(c, n), cells, against ? 3 : 5)));
	writeFileSync(join(folder, 'results.json'), JSON.stringify(shots.map(({ png, ...s }, i) => ({ name: names[i], ...s })), null, '\t'));
	const drawn = shots.filter((s) => s.png).length;
	console.log(`${drawn} of ${cases.length} drawn, ${failed} failed: ${join(folder, 'sheet.png')}`);
	if (failed) process.exitCode = 1;
}

async function main() {
	const known = { shot: 2, views: 2, clip: 2, run: 1, check: 0, find: 1, clothes: 1, poses: 0, script: 1 };
	if (!(verb in known) || rest.length < known[verb]) {
		console.log(USAGE);
		process.exitCode = 2;
		return;
	}
	const started = performance.now();
	const madeUp = verb === 'check';
	const [server, id] = await Promise.all([madeUp ? null : serve(), bundle(of)]);
	const browser = new Browser({ name: browserName, angle, profiles: join(WORK, 'profiles') });
	/** Where the page with the renderer of `commit` is. */
	const address = async (commit) => {
		const page = `${commit ? await bundle(commit) : id}/index.html`;
		return madeUp ? `${pathToFileURL(join(PAGES, page)).href}?spheres` : `${server.base}/${page}`;
	};
	try {
		const page = await browser.open(await address());
		console.log(await page.run(() => lab.graphics()));
		if (verb === 'script') {
			const script = await import(pathToFileURL(resolve(rest[0])).href);
			await script.default({ ...page, args: rest.slice(1) });
		} else if (verb === 'shot') {
			const [shot] = await draw(page, [JSON.parse(rest[0])]);
			console.log(describe(shot));
			tell(shot);
			for (const l of shot.log ?? []) console.log(`  ${l}`);
			if (shot.png) {
				mkdirSync(dirname(resolve(rest[1])), { recursive: true });
				writeFileSync(rest[1], bytes(shot.png));
			}
			if (!shot.png || shot.errors.length) process.exitCode = 1;
		} else if (verb === 'views') {
			const one = rest[0].trim().startsWith('{');
			const cases = one ? [JSON.parse(rest[0])] : casesOf(rest[0]).filter((k) => k.figure);
			const names = await page.run((cases) => cases.map(lab.nameOf), cases);
			for (const [i, shot] of (await draw(page, cases, 'views')).entries()) {
				console.log([one ? '' : names[i].padEnd(42), describe(shot)].filter(Boolean).join('  '));
				tell(shot);
				const out = resolve(one ? rest[1] : join(rest[1], `${names[i]}.png`));
				mkdirSync(dirname(out), { recursive: true });
				if (shot.png) writeFileSync(out, bytes(shot.png));
				if (!shot.png || shot.errors.length) process.exitCode = 1;
			}
		} else if (verb === 'clip') {
			const { file, log, ...made } = await page.run((k) => lab.clip(k), JSON.parse(rest[0]));
			mkdirSync(dirname(resolve(rest[1])), { recursive: true });
			writeFileSync(rest[1], bytes(file));
			console.log(JSON.stringify(made));
			for (const l of log) console.log(`  ${l}`);
			if (!made.fits) process.exitCode = 1;
		} else if (verb === 'find') {
			const sections = [];
			for (const words of rest[0].split(',').map((w) => w.trim()).filter(Boolean)) {
				const found = await page.run((w, k, o) => lab.find(w, k, o), words, { body: bodyOf, figure }, { limit, each, only });
				if (!found.length) console.log(`\n${words}: nothing`);
				for (const { heading, lines } of found) console.log(`\n${heading}\n${lines.join('\n')}`);
				sections.push(...found);
			}
			if (sections.length) {
				const out = resolve(rest[1] ?? join(WORK, 'find', `${rest[0].replace(/[^A-Za-z0-9]+/g, '-')}.png`));
				mkdirSync(dirname(out), { recursive: true });
				writeFileSync(out, bytes(await page.run((s) => lab.stack(s), sections.map(({ heading, png }) => ({ heading, png })))));
				console.log(`\n${out}`);
			} else process.exitCode = 1;
		} else if (verb === 'clothes' || verb === 'poses') {
			// The words may be left out.
			const out = /\.png$/i.test(rest.at(-1) ?? '') ? rest.pop() : null;
			const [words = '', kind = ''] = verb === 'clothes' ? [rest[1], rest[0]] : rest;
			const k = { body: bodyOf, figure, worn: beside };
			const made =
				verb === 'clothes'
					? await page.run((s, w, k, o) => lab.clothes(s, w, k, o), kind, words, k, { limit, page: page_, each })
					: await page.run((w, k, o) => lab.poses(w, k, o), words, k, { limit, page: page_, like: like && JSON.parse(like), near, by });
			if (made) {
				const file = resolve(out ?? join(WORK, 'find', `${[verb, kind, words, near, by].filter(Boolean).join('-').replace(/[^A-Za-z0-9]+/g, '-')}.png`));
				mkdirSync(dirname(file), { recursive: true });
				writeFileSync(file, bytes(await page.run((s) => lab.stack(s), [{ heading: made.heading, png: made.png }])));
				console.log(`\n${made.heading}\n${made.lines.join('\n')}\n\n${file}`);
			} else {
				console.log('nothing');
				process.exitCode = 1;
			}
		} else if (madeUp) {
			const cases = (await page.run(() => lab.spheres)).map((sphere) => ({ sphere, size: [400, 400] }));
			await runCases(browser, page, address, cases, resolve(rest[0] ?? join(WORK, 'check')));
		} else {
			await runCases(browser, page, address, casesOf(rest[0]), resolve(rest[1] ?? join(WORK, basename(rest[0], '.json'))));
		}
	} finally {
		await browser.close();
		server?.close();
		rmSync(join(PAGES, id), { recursive: true, force: true });
	}
	console.log(`${((performance.now() - started) / 1000).toFixed(1)} s`);
}

await main().catch((e) => {
	console.error(e.message);
	process.exitCode = 1;
});
