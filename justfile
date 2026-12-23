# Your repo owns this file — the template never overwrites it (copier _skip_if_exists).
# Shared recipes live in common.just, kept in sync via `copier update`. `just --list` to see all.
import? 'common.just'

default:
    @just --list

# --- repo-local recipes below (add yours here) ---

# Not through a shell: on Windows it takes a case's JSON apart.
# Pictures of the renderer without the lab or a window; no arguments: how.
[positional-arguments]
[script('node')]
render *args:
    import(require('node:url').pathToFileURL('apps/lab/render/render.mjs'))
