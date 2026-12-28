# sc-render

Star Citizen items rendered the way the game's inventory shows them, from the user's own
`Data.p4k`. A Rust crate, a Tauri plugin and a framework-free TypeScript renderer, plus the lab
app they are developed in.

```
crates/sc-render/                GPU prep: models packed for upload, .mtl as data, DDS decoded
                                 (mips, normal / gloss packing), hue LUT, skeletons; the
                                 SceneItem / ShipScene contracts and their builders from
                                 holotable's scene.
                                 `mannequin_scene` / `character_scene`: any items tried on.
crates/tauri-plugin-sc-render/   Commands (load_model / load_material / load_skeleton /
                                 load_pose / window_shown) and the
                                 `scr` byte scheme; `RenderState::evict` for a resident host.
                                 Capability `sc-render:default`.
packages/sc-render/              @veelume/sc-render: Cell (items: materials, posing, capture)
                                 and ShipView (ships: holo, materials, slice, highlight by
                                 port path). The host passes a RenderSource; `./tauri` is the
                                 plugin's, `./svelte` Viewport and ShipViewport. Ships source,
                                 no build step.
apps/lab/                        sc-item-render: the lab app (Tauri + SvelteKit). Its catalog
                                 (DataCore items, Starlume inventory dumps, .chf colours) and
                                 the ship damage tooling (collision shell, shots, exposure)
                                 are apps/lab/crates/lab-catalog, not part of the library.
apps/lab/crates/lab-clips/       The picture formats a clip is exported in; videos are the page's.
apps/lab/render/                 Pictures and clips without the lab or a window (see Running it),
                                 fed by apps/lab/crates/lab-serve over localhost.
```

## Where things belong

The split is a Firefly decision (project `sc-item-render`, "The renderer is its own repo;
holotable keeps only game knowledge"):

- **sc-holotable**: game knowledge: format readers, item recipes, scene assembly
  (`Visuals::scene`). A reader or a rule about the game's data goes there, not here.
- **This repo**: turning that into pixels. Decoding and packing, shaders, posing, lighting, the
  cell.
- **Apps** (Starlume, the lab): presentation (`Fallback` poses), their own inventory data, icon
  caching per game build.

Nothing here may ship game data: every asset is read from the local install at runtime.

## Rules

- **`packages/sc-render/src/types.ts` is generated** from the crate's types:
  `cargo run -p sc-render --features specta --example export_types`. Rerun it after changing
  any type the package consumes.
- **The package never talks to Tauri directly** except in `src/tauri.ts`. Everything else
  reads through `RenderSource` and the `Library` cache in front of it.
- **Where a change goes in the package**: `cell.ts` and `ship.ts` are the two views, both opened by
  `renderer.ts`; `assemble.ts` turns a scene into meshes, `rig.ts` holds the bones, `materials/`
  one file per shader family, whose head says which of the game's rules it follows. Patch three's
  shaders with `swap` / `patchChunk`, never a bare `.replace`: they warn when three changed.
- **Files load side by side, scenes are built in order**: `assemble` asks for everything at once,
  `Library` reads `AT_ONCE` of them at a time, and `rank` keeps the draw order the same whichever
  comes first. A ship's interior is loaded when a slice or the X-ray first shows it.
- **three is pinned to one minor** (peer `>=0.186 <0.187`): the materials patch three's shader
  chunks by source line and warn when a chunk changed. Bumping three means checking those
  warnings in the lab.
- **Bumping holotable**: the `sc-*` workspace dependencies in the root `Cargo.toml` move
  together, to the tag the consuming app pins (`Scene` crosses the crate boundary, and two
  holotable versions make it two types). Compare `scene_probe` output (lab-catalog example)
  before and after. Some ports of a ship name a node its hull does not have; both the holo and
  `buildScene` then place the part from the ship's origin, as holotable asks.
- **A view draws on demand.** No animation loop: a frame comes from orbit, resize or a setter,
  and from the holo only while parts are swapping in or fading. The exceptions are
  `Cell.play` and a head still turning to the viewer (it stops once it has arrived), and only
  while the canvas is on screen and its window shows (`RenderSource.shown`: WebView2 does not tell
  the page it was minimised or hidden). Hosts are resident tray apps; `dispose` must free the GPU
  memory.
- **The holo is built in Rust** (`Assets::holo`) and posted to WebView2 as a shared buffer: one
  file at a time over the bridge cost a capital ship 6 to 13 s. It opens at the game's level 2
  and each part refines on its own (`holo-model.ts`; `REFINE_PIXELS` is the one tuned number).
  Probe:
  `cargo run -p lab-catalog --release --example ship_load_cost -- --all`. A Tauri bump can move
  `webview2-com`; the plugin's own dependency must match it.
- **Saved characters** (`PartLook`, `looks` of `Cell.show`): the lab reads the `.chf` and the
  face's `.dna` (`lab-catalog/src/{look,face}.rs`, StarBreaker's crates) into values under the
  shaders' own names and an offset per vertex; `face.ts` makes hair and brows follow the head.
  Values go only to the submaterials the game's customizer edits (`PartLook.submaterials`). Skin
  scatter (`SKIN_LIGHT_GLSL`), the eyelids' shade, hair's self-shadow and its density up close
  (`HAIR_FAR_LEVEL`) are fits, checked against screenshots; the rest is the game's. So are the
  shadow offsets (`SKIN_SHADOW_LIFT`, `HAIR_SHADOW_LIFT`): too large and the shadow under the chin
  goes. Hair on the head casts as many points as its opacity (`hairCasters`).
- **What worn items ask of each other** (`published.rs`, `follow_tags`): a hat publishes `$hatHair++`
  among its item tags, and the hair has a cut under that name; the scalp takes the hair's material the
  same way. holotable reads only the clothing type of headgear, which most hats leave empty; once it
  reads the tags, this file can go. `character_scene` applies it; after a bare `Visuals::scene` of a
  character call it yourself. An item without a model for the body is `left_out`.
- **Tint palettes** come with the scene: a record's own, else the one its material names, which only
  `Assets::fill_palettes` adds (the assembly itself reads no materials). A host calls it on every scene it
  assembles, `character_scene`'s too; without it turrets, doors and components stay uncoloured.
- **What loading costs** is mostly textures and shaders. `texture_files.rs` reads only a texture's
  levels up to the size asked for and finds its files by hash; it can go once holotable does both.
  Shaders are compiled side by side before the first draw (`compile`): a new kind of pass must do the
  same, or the first draw waits for one after the other. A model that goes is freed with `freeModel`,
  which keeps its shader programs for the next. The `Library` keeps every texture it has read until
  the host calls `Library.evict`.
- **One mesh per node and material** (`loadPiece` in `assemble.ts`): submeshes that share both are joined. Every lamp
  with a shadow or picture draws the whole figure again, so draw calls are what a stage costs.
- **Motions** (`SceneItem.motions`, `Cell.play(id)`): whole `.caf` clips, sampled per frame in
  Rust (`Assets::motion`, `/motion`); `CharacterRig.follow` / `move` carry bones, worn items and
  added bones along. Clips are layered in Rust (`motion.rs`): one that moves only part of the
  body plays over the idle, one that adds to a pose over the game's stand (over the idle its hands
  land in the face), and `over` lays a second on top for the upper body, the way the game's
  Mannequin tables (`Players/playerMotionAimPoseCorrection.adb`) hold a carried weapon. Clips that
  travel are held on the spot. The figure is framed, and `capture` taken, in the still pose. Cloth
  and straps stay stiff. `play` also takes a clip's path: the lab's Figure page lists every one
  (`lab-catalog/src/motions.rs`), to choose which the library offers (`motions()` in `scene.rs`).
  `Cell.playChain` plays several after each other (`Assets::motion_chain`, `/motion_chain`): each
  goes over into the next, and with `looped` the last into the first.
- **Poses of one's own** (`Cell.adjust`, `rig.ts`): a hook that changes every pose after the motion and
  before the head turns: `body` any bone of the skeleton, `added` the bones worn skins bring (a face's
  194). What a case can say is built on it (`apps/lab/src/lib/checks/pose.ts`): `pose` (hands placed by
  reach, palm and grip; bones turned; an expression), `hold` (any item on a bone, by default
  `RightWeaponBone`, where the game's grips fit) and `caption`. Start from the game's clip that comes
  nearest (`list_motions`: emotes, `weapons/<item>`, `carry_lowered`) and change only what differs. These
  expressions are fits by hand, for what no face animation of the game's does. Examples: `cases/poses.json`.
- **Choosing by look**, when no name says it: `just render poses` draws the kinds of poses all of a body's
  animations have, `--near "right hand, face"` those with these places close to each other, `--like
  '<case>'` the nearest to a pose, `--by arms` to its arms only. So start a pose by hand from `--like` of its
  first draft, or of a clip and its `time`. `just render clothes jackets "red"` draws what there is to wear,
  on the figure. Both print what a case takes. The index (`lab-catalog/src/poses.rs`) has some moments of
  every clip, layered as they play (`Assets::motion_reader`), and is kept like the catalog.
- **Whether a pose is right** is measured, not only looked at. `just render views` draws a figure's case from
  all sides and close up (face, hands, feet), looking everywhere at the case's own viewer. Lines with `>`
  say what the picture hides: a hand that does not get to its `to`; a joint bent further than the game's
  animations do (`checks/joints.ts`); and for each pair in `touch` how far apart it is, or how deep in, with
  the move that makes it touch (`checks/touch.ts`; triangles as drawn, without hair and glass). Add that move
  to the `to` and measure again. `close` frames a part. The table of joints (`joint-fit.ts`) is generated:
  `cargo run --release -p lab-catalog --example joint_fit -- apps/lab/src/lib/checks/joint-fit.ts`.
  Show a new pose plain first, stage and lamps once the body is right.
- **Bones between the joints** (`muscles.ts`): `…_def` (muscles) and `…_Start_sIk1` (twist at wrist,
  ankle, shoulder and hip) carry the skin, and only the game's clips move them: no file has a rule. After
  `body` they go along with what it changed; one it moved itself, or whose joints stayed, is left alone.
  The table (`muscle-fit.ts`) is generated from the clips, for each body:
  `cargo run -p lab-catalog --example muscle_fit -- packages/sc-render/src/muscle-fit.ts`. Without them the
  skin is 1 to 3 cm off (6 at worst), with them mostly under 0.5. That is not what makes legs bent by hand
  look wrong at the hip: the stand has its thighs 6 degrees back, and who sits tips the pelvis back and
  bends the spine forward. `Hips` 10, `Spine` and `Spine1` -10 each, `LeftUpLeg` and `RightUpLeg` 67 comes
  out as the game's sitting clips.
- **Face animations** (`Cell.playFace`, `face-motion.ts`; `face` of a case): the game's `_face.caf` clips
  move no bones, they turn the controls of the head's expression rig (channels are the CRC32 of
  `CTL_...` names, the value is the position's x). `lab-catalog/src/face_motion.rs` reads the rig
  (`.RigLogic`) and the head's `.dna` and works out per frame where the bones go and how far each shape
  of the surface is on (`FaceMotion`), for a saved character's own mix of heads. Eyes and teeth go with
  their bones, brows and lashes also with the head's surface. A body's clip has its face in
  `face/<name>_face.caf` beside it. The surface is moved on the CPU: morph targets would take one of a
  material's 16 texture slots. The head's skinning is worked out there too (`FaceSkin`): the GPU's four
  bones a vertex miss the lid's fold by millimetres, and normals turned with the bones leave it dark in a
  blink. The rig's wrinkle maps are not drawn. Probe:
  `cargo run -p lab-catalog --example face_probe -- [clip] [male|female] [.chf]`. The reader belongs in
  holotable.
- **Looking at the viewer** (`SceneItem.look`, `gaze.ts`, `Cell.lookAtViewer`): a character's head
  and eyes follow the camera, on top of any motion; a mannequin's never do. Neck and head are turned
  by the game's own look poses, `nw_neck_only_lookposes.aim`: a `.caf` under other chunk ids
  (`motion::read_look_poses`; holotable does not read them yet), 3 rows of 7 directions, blended.
  That this set is the one the character creator uses, how much of the way the head goes (`HEAD`,
  the eyes go the rest), the reach and the speed are fits. The turn is measured from where a motion
  has the head on average, so its nods stay. `capture` looks ahead. Place the camera before posing:
  the head aims at it.
- **Locations** (`ShipView.setLocation`, `location.ts`, `game-light.ts`): the panorama the game
  baked at a spot is surroundings, floor picture and ambient light; up to four lamps shine live,
  scaled so the panorama's floor comes out right, and the first casts the only shadow. Exposure
  and curve are the game's. The list of places, and which lamps count there, are in the lab
  (`lab-catalog/src/locations.rs`); holotable reads the containers. Probe:
  `cargo run -p lab-catalog --example location_probe -- hangar`. Cells keep the inventory's light.
- **Stages** (`Cell.setStage`, `stage.ts`): a room of the game's own pieces around a figure, lit by
  its own lamps with the game's falloff, exposure and curve. `DARK_BAY` is the bay of the store's career
  kit pictures, rebuilt from the kit they were made with; no place in the files has it, so where
  the pieces stand and all of its lamps are fits by eye. Three things keep it from
  looking harsh: the room's own light, captured where the figure stands (`capture`, two bounces);
  lamps with a size, for wide highlights (ship locations too) and a shadow that softens with
  distance (`game-light.ts`; needs `BasicShadowMap`); and bloom, spread before the exposure (`Film`).
  Highlights also widen where the surface turns within a pixel, or thin edges sparkle.
  The exposure is measured once per show, and the figure turns only about the vertical.
  `CHARACTER_CREATOR` is read instead of built: `Assets::container_scene` (`container.rs`) gives an
  object container's models and lamps, with each lamp's shadow, picture, clip box and the panel it
  makes glow. A lamp with a shadow or a picture is drawn in a pass of its own, since a material has
  16 texture slots. It was checked against a screenshot through the game's own camera: fix what
  differs in the renderer, never by changing a lamp.
- **Bytes for the page** are laid out in `sc_render::wire` and read in `decode.ts`, for the plugin
  and `lab-serve` alike. Change both together.
- **Exact pictures**: `Cell.hold(seconds)` stops at a moment with the head arrived and nothing
  drawing by itself, `setView` and `through` (a camera in the stage's coordinates) place the
  view, `resize` takes a pixel ratio, `ShipView.lookFrom` and `settled` do it for ships, `stats`
  counts a frame over all its passes.
- **The lab's pages** (`apps/lab/README.md`) are all laid out by `Workbench`, and what they draw
  goes through `Drawing.run`, where only the newest counts. Figure and Clips share one figure
  (`figure.svelte.ts`).
- **Clips** (`apps/lab/src/lib/clips/`): `makeClip` draws a chain frame by frame with `Cell.hold`,
  and `fit` goes down a ladder of frame rates and qualities until the file fits what `targets.ts`
  says the app takes. WebP, GIF, APNG and JPEG XL are encoded in Rust (`lab-clips`); AVIF and WebM
  by WebView2 as two videos, colour and cover, since it encodes no alpha; MP4 has none. Videos are
  steered by bitrate: a fixed quantizer stays four times too large at its worst. `jxl-encoder` is
  AGPL, so nothing of `lab-clips` may move into the library's crates.
- **The Checks page** draws the cases of `apps/lab/render/cases` in WebView2 and compares them with
  the pictures kept last; `just render` does the same without a window.

## Running it

```
just dev        # tauri dev (apps/lab)
just check      # what CI runs: fmt, clippy -D warnings, svelte-check
```

`tauri dev` watches only `apps/lab/src-tauri`: after changing `crates/` or
`apps/lab/crates/`, touch a file there to rebuild.

Check a change to the renderer with pictures first; no window opens and the lab need not run:

```
just render check                                 # made-up spheres, no game needed, seconds
just render run figures --against HEAD            # cases/figures.json, this tree beside the last commit
just render shot '{"figure":"character","stage":"Dark bay","size":[1280,720]}' target/a.png
just render clip '{"figure":"character","clip":{"steps":[{"clip":"idle","length":2}]}}' target/a.webp
just render views '{"figure":"mannequin","pose":{"right":{"to":[0.2,0.4,1.4]}},"touch":[["right hand","head"]]}' target/a.png
just render find "facepalm, medpen inject, mug"    # a sheet of animations and items with these words
just render poses --near "right hand, face"        # animations by how the body is in them; or --like '<case>'
just render clothes jackets "red"                  # what there is to wear, on a figure
just render script some.mjs                       # a script of your own against the page
```

`just render` lists the rest, `Case` in `apps/lab/src/lib/checks/draw.ts` what a case can say. Look
at the `sheet.png` it names, not only at the verdicts. All of it stays in `target/render`: it shows
the game's art and the player's own things, so commit cases, never pictures. `--against` a commit
takes its TypeScript only; for a change in Rust, `run` before it and compare with that folder.
To compare times, run a case with `frames` with and without `--of HEAD`, one right after the other:
times from an earlier hour say how busy the computer was. `--release` builds the Rust side as a host
ships it; judge loading times only with that.
For a picture of one's own start with `find`: it prints, by the sheet's numbers, what a case takes as
`motion`, `hold` and `worn`. A helmet needs a suit under it: name an undersuit too, or the figure
gets the mannequin's grey one.
Answers of the catalog are kept until the game or `lab-serve` changes, and the catalog itself
(`Catalog::load_kept`, 2 s to read) until the game, `lab-catalog/src` or `Cargo.lock` does; the first
run after that takes several seconds longer. It does not cover the lab's pages, the Tauri commands, WebView2's shared
buffers, `window_shown` or the mouse: those still need `just dev`; its Checks page covers the
commands and the buffers.

## Releasing

Consumers pin a tag: `github:VeeLume/sc-render#vX.Y.Z&path:packages/sc-render` for the package,
`{ git = "https://github.com/VeeLume/sc-render", tag = "vX.Y.Z" }` for the crates. Bump the
versions in `packages/sc-render/package.json` and both crate manifests together, then tag.
Never move a tag.

## Template provenance

- `.copier-answers.yml` → template-rust (justfile, git hooks, CI caller), `app_dir: apps/lab`.
- `apps/lab/.copier-answers-tauri.yml` → template-tauri (the app scaffold). It was scaffolded
  as its own repo (`workspace: true`) before moving here; the root `Cargo.toml` is now the
  hand-written workspace, so check what a `copier update` of the scaffold proposes for
  `Cargo.toml` before accepting it.

## Git

Conventional Commits, enforced by `.githooks/commit-msg`. `pre-commit` runs `cargo fmt` and
re-stages; `pre-push` runs fmt + clippy. Hooks activate via `git config core.hooksPath .githooks`.
