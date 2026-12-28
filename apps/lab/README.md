# SC Item Render

The lab the renderer is developed in: Star Citizen's items, characters and ships drawn from the
local install, and short clips of them for chats. It is run from the repository and never
released.

Tauri 2, SvelteKit (SPA), Svelte 5, Tailwind v4 and `@veelume/ui`, scaffolded from
[VeeLume/template-tauri](https://github.com/VeeLume/template-tauri).

## Running it

```sh
pnpm install
pnpm tauri dev
```

Nothing else has to be installed: every encoder is built with the lab or part of WebView2.

## Pages

- **Items**: any item of the game, or of an inventory dump with what is attached to it, as its
  inventory cell shows it.
- **Figure**: a shop mannequin or the player's character: who it is, what it wears, how it moves.
- **Clips**: animations of that figure put one after the other, and exported as a sticker, picture
  or video. Under "For" is what it is made for: the lab knows the size and length each app takes,
  and lowers quality and frame rate until the file fits.
- **Ships**: a ship with its loadout and interior; the Damage tab shoots at it.
- **Checks**: the cases of `render/cases` drawn in WebView2 and laid beside the pictures kept from
  before. Without a window: `just render`, which also finds
  animations and items to choose from by name (`just render find`), animations by pose
  (`just render poses`) and clothes as worn (`just render clothes`), and draws a pose from all sides, with what
  is wrong with it in numbers (`just render views`).

## Layout

```
src/lib/bindings.ts      GENERATED from the commands in src-tauri/src/lib.rs
src/lib/figure.svelte.ts who the figure is and what it wears, for Figure and Clips
src/lib/clips/           a clip: its blocks, what each app takes, frames, videos
src/lib/checks/          drawing a case; also what `just render` draws with
src/lib/components/      Workbench is the layout every page uses; the rest is `@veelume/ui`
render/                  pictures and clips without the lab or a window
crates/lab-catalog/      the game's items, animations, characters, ships and locations
crates/lab-clips/        the picture formats: WebP, GIF, APNG, JPEG XL, AVIF's container
crates/lab-serve/        the lab's commands over localhost, for `render/`
src-tauri/               the window and its commands
```

Exported clips and the pictures of Checks are in `clips/` and `checks/` under the app's data
folder. They show the game's art, so they stay out of the repository.

## Conventions

- **`bindings.ts` is generated** on every debug build from the commands in `collect_commands!`:
  `cargo run -p sc-item-render --features bindgen --bin export-bindings`.
- **A page re-mounts on every visit.** What should outlive that is in `src/lib`.
- **`theme.css` is GENERATED** by the kit's `veelume-theme`; the command is in its first lines. Sizes
  and gaps are the kit's too: `--control`, `--row`, `--pad`, `--gap`.
- **Icons go by what they mean** (`<Icon icon="delete" />`). The lab's own are in `src/lib/icons`.
- **`jxl-encoder` is under the AGPL.** That is fine for a lab nobody is given a build of. It must
  not get into the renderer's own crates, and a release of the lab would have to drop it.

## Template updates

Tooling (justfile, git hooks, CI) comes from `template-rust`; the app scaffold from
`template-tauri`. They keep separate answers files:

```sh
copier update                                # tooling
copier update -a .copier-answers-tauri.yml   # scaffold
```
