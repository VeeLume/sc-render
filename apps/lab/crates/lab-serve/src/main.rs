//! The renderer's source and the lab's catalog over localhost, for
//! `apps/lab/render`: pictures without the lab's window.
//!
//! `lab-serve <pages> <cache>` serves the files of `<pages>` and keeps what
//! the catalog answered in `<cache>`. Its first line of output is
//! `{"port", "token"}`. It answers only requests that carry the token in
//! their path and name this machine as their host, and ends when its stdin
//! does, however the process that started it went.

use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::Read;
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use lab_catalog::{Body, Catalog, ChildSpec};
use lab_clips::{Desk, Format};
use sc_render::{Assets, HoloRequest, ScenePart, wire};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use tiny_http::{Header, Method, Request, Response, Server};

type Answer<T> = Result<T, String>;

/// Requests answered at once.
const WORKERS: usize = 12;

struct App {
    assets: Assets,
    catalog: OnceLock<Answer<Catalog>>,
    /// Models waiting to be fetched, by id.
    buffers: Mutex<HashMap<u64, Vec<u8>>>,
    ids: AtomicU64,
    desk: Desk,
    /// `/<token>/`, which every path starts with.
    prefix: String,
    host: String,
    pages: PathBuf,
    archive: PathBuf,
    cache: PathBuf,
    /// Where the catalog is kept, over changes to this program.
    kept: PathBuf,
}

fn text(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn json_of<T: serde::Serialize>(r: Result<T, impl std::fmt::Display>) -> Answer<Value> {
    serde_json::to_value(r.map_err(text)?).map_err(text)
}

/// An argument of a command; one left out reads as `null`.
fn arg<T: DeserializeOwned>(args: &Value, name: &str) -> Answer<T> {
    serde_json::from_value(args[name].clone()).map_err(|e| format!("{name}: {e}"))
}

fn body(args: &Value) -> Answer<Body> {
    Ok(arg::<Option<Body>>(args, "body")?.unwrap_or_default())
}

impl App {
    /// Most of a minute the first time after a game update, then a second or
    /// two: only what the cache cannot answer asks for it.
    fn catalog(&self) -> Answer<&Catalog> {
        let build = || {
            let t = Instant::now();
            let c = Catalog::load_kept(&self.assets, &self.archive, &self.kept).map_err(text);
            eprintln!("catalog there in {:.1?}", t.elapsed());
            c
        };
        self.catalog
            .get_or_init(build)
            .as_ref()
            .map_err(Clone::clone)
    }

    fn keep(&self, buffer: Vec<u8>) -> u64 {
        let id = self.ids.fetch_add(1, Ordering::Relaxed);
        self.buffers.lock().unwrap().insert(id, buffer);
        id
    }

    fn command(&self, name: &str, args: &Value) -> Answer<Value> {
        match self.ask_install(name, args)? {
            Some(answer) => Ok(answer),
            None => self.ask_catalog(name, args),
        }
    }

    /// What needs no catalog to answer; `None` for the catalog's commands.
    fn ask_install(&self, name: &str, args: &Value) -> Answer<Option<Value>> {
        let assets = &self.assets;
        let path = || arg::<String>(args, "path");
        Ok(Some(match name {
            "load_model" => {
                let level: Option<u8> = arg(args, "level")?;
                let m = assets
                    .model_level(&path()?, level.unwrap_or(0))
                    .map_err(text)?;
                json!({ "info": m.info, "id": self.keep(m.buffer) })
            }
            "load_holo" => {
                let root: ScenePart = arg(args, "root")?;
                let request: Option<HoloRequest> = arg(args, "request")?;
                let h = assets.holo(&root, &request.unwrap_or_default());
                json!({ "info": h.info, "id": self.keep(h.buffer) })
            }
            "load_material" => json_of(assets.material(&path()?))?,
            "load_container" => json_of(assets.container_scene(&path()?))?,
            "load_skeleton" => json_of(assets.skeleton(&path()?))?,
            "load_pose" => {
                let skeleton: String = arg(args, "skeleton")?;
                let clip: String = arg(args, "clip")?;
                json_of(assets.pose(&skeleton, &clip))?
            }
            "location" => json_of(lab_catalog::location(assets, &arg::<String>(args, "id")?))?,
            "list_motions" => json!(lab_catalog::motions(assets, body(args)?)),
            "pose_index" => {
                let t = Instant::now();
                let index = lab_catalog::pose_index(assets, &self.archive, &self.kept, body(args)?);
                let index = index.map_err(text)?;
                eprintln!("poses there in {:.1?}", t.elapsed());
                let (clips, points) = (&index.clips, &index.points);
                let info = json!({ "clips": clips, "points": points, "moments": index.clip.len() });
                json!({ "info": info, "id": self.keep(index.bytes()) })
            }
            "face_motion" => {
                let head: String = arg(args, "geometry")?;
                let clip: String = arg(args, "clip")?;
                let file: Option<PathBuf> = arg(args, "file")?;
                let face = lab_catalog::face_motion(assets, &head, &clip, file.as_deref());
                json_of(face)?
            }
            "list_character_files" => json_of(lab_catalog::character_files())?,
            "clip_frames" => {
                let png: Vec<String> = arg(args, "png")?;
                json_of(self.desk.put(&png, arg(args, "seconds")?))?
            }
            "clip_encode" => {
                let format: Format = arg(args, "format")?;
                json_of(self.desk.encode(format, arg(args, "quality")?))?
            }
            "clip_avif" => json_of(lab_clips::avif(&arg::<lab_clips::Video>(args, "video")?))?,
            _ => return Ok(None),
        }))
    }

    /// The catalog's answer, from disk where the same was asked before.
    fn ask_catalog(&self, name: &str, args: &Value) -> Answer<Value> {
        // The file it is read from besides the install.
        let from = match name {
            "load_inventory" | "load_character" => Some(dump_path()?),
            "character_look" => Some(PathBuf::from(arg::<String>(args, "path")?)),
            _ => None,
        };
        let mut h = DefaultHasher::new();
        (name, args.to_string(), from.as_deref().map(stamp)).hash(&mut h);
        let file = self.cache.join(format!("{name}-{:016x}.json", h.finish()));
        if let Ok(kept) = std::fs::read(&file) {
            return serde_json::from_slice(&kept).map_err(text);
        }
        let answer = self.look_up(name, args, from.as_deref())?;
        // Whole or not at all: another run may be reading.
        let part = self.cache.join(format!(
            "{:016x}-{}-{}.part",
            h.finish(),
            std::process::id(),
            self.ids.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::write(&part, answer.to_string()).map_err(text)?;
        std::fs::rename(&part, &file).map_err(text)?;
        Ok(answer)
    }

    fn look_up(&self, name: &str, args: &Value, from: Option<&Path>) -> Answer<Value> {
        let assets = &self.assets;
        let guid = || arg::<String>(args, "guid");
        let dump = || std::fs::read_to_string(from.ok_or("no dump")?).map_err(text);
        match name {
            "search_items" => {
                let words: String = arg(args, "query")?;
                let limit: Option<usize> = arg(args, "limit")?;
                Ok(json!(self.catalog()?.search(&words, limit.unwrap_or(200))))
            }
            "item_scene" => {
                let children: Option<Vec<ChildSpec>> = arg(args, "children")?;
                let (guid, body) = (guid()?, body(args)?);
                let catalog = self.catalog()?;
                json_of(catalog.scene(assets, &guid, children.as_deref(), body))
            }
            "try_on" => {
                let character: Option<ChildSpec> = arg(args, "character")?;
                let worn: Vec<String> = arg(args, "worn")?;
                let body = body(args)?;
                let catalog = self.catalog()?;
                json_of(catalog.try_on(assets, body, character.as_ref(), &worn))
            }
            "list_ships" => Ok(json!(self.catalog()?.ships())),
            "ship_view" => json_of(self.catalog()?.ship(assets, &guid()?)),
            "load_inventory" => json_of(self.catalog()?.inventory(&dump()?)),
            "load_character" => json_of(self.catalog()?.character(&dump()?)),
            "character_look" => {
                let path: String = arg(args, "path")?;
                json_of(self.catalog()?.character_look(assets, path))
            }
            other => Err(format!("unknown command {other}")),
        }
    }

    fn page(&self, name: &str) -> Option<(&'static str, Vec<u8>)> {
        let kind = match name.rsplit('.').next()? {
            "html" => "text/html",
            "js" => "text/javascript",
            _ => return None,
        };
        if name.starts_with('/') || name.contains("..") || name.contains(['\\', ':']) {
            return None;
        }
        Some((kind, std::fs::read(self.pages.join(name)).ok()?))
    }

    fn answer(&self, request: &mut Request) -> (u16, &'static str, Vec<u8>) {
        let host = request.headers().iter().find(|h| h.field.equiv("Host"));
        let here = host.is_some_and(|h| h.value.as_str() == self.host);
        let url = request.url().to_string();
        let Some(rest) = url.strip_prefix(&self.prefix).filter(|_| here) else {
            return (403, "text/plain", Vec::new());
        };
        let (path, query) = rest.split_once('?').unwrap_or((rest, ""));
        let bytes = "application/octet-stream";
        let answer = if let Some(name) = path.strip_prefix("command/") {
            if *request.method() != Method::Post {
                return (405, "text/plain", Vec::new());
            }
            serde_json::from_reader(request.as_reader())
                .map_err(text)
                .and_then(|args| self.command(name, &args))
                .map(|v| ("application/json", v.to_string().into_bytes()))
        } else if let Some(id) = path.strip_prefix("buffer/") {
            let id = id.parse::<u64>().ok();
            let buffer = id.and_then(|id| self.buffers.lock().unwrap().remove(&id));
            buffer.map(|b| (bytes, b)).ok_or("no such buffer".into())
        } else if let Some(route) = path.strip_prefix("bytes/") {
            wire::answer(&self.assets, route, &wire::query(query)).map(|b| (bytes, b))
        } else {
            let page = path.strip_prefix("page/").and_then(|n| self.page(n));
            page.ok_or("nothing here".into())
        };
        match answer {
            Ok((kind, body)) => (200, kind, body),
            Err(e) => (404, "text/plain", e.into_bytes()),
        }
    }
}

/// Starlume's inventory dump, where the lab reads it.
fn dump_path() -> Answer<PathBuf> {
    let data = std::env::var("APPDATA").map_err(text)?;
    let file = Path::new(&data).join("starlume-dev/dossier/inventory.json");
    if file.exists() {
        Ok(file)
    } else {
        Err("no inventory dump on this machine".into())
    }
}

/// Changes whenever the file does.
fn stamp(file: &Path) -> u64 {
    let mut h = DefaultHasher::new();
    if let Ok(m) = std::fs::metadata(file) {
        (m.len(), m.modified().ok()).hash(&mut h);
    }
    h.finish()
}

/// The folder for what this program answers from this archive: a game update
/// or a change to the code that builds scenes starts an empty one.
fn cache_for(root: &Path, archive: &Path) -> Answer<PathBuf> {
    let mut h = DefaultHasher::new();
    let program = std::env::current_exe().map_err(text)?;
    (archive, stamp(archive), stamp(&program)).hash(&mut h);
    let folder = root.join(format!("{:016x}", h.finish()));
    std::fs::create_dir_all(&folder).map_err(text)?;
    Ok(folder)
}

fn main() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let args: Vec<PathBuf> = std::env::args_os().skip(1).map(PathBuf::from).collect();
    let [pages, cache] = args.as_slice() else {
        return Err("usage: lab-serve <pages> <cache>".into());
    };
    let archive = sc_discovery::discover_primary()?.root.join("Data.p4k");
    let server = Server::http("127.0.0.1:0")?;
    let port = server.server_addr().to_ip().ok_or("no port")?.port();
    let mut secret = [0u8; 32];
    getrandom::fill(&mut secret).map_err(text)?;
    let token: String = secret.iter().map(|b| format!("{b:02x}")).collect();
    let app = App {
        assets: Assets::open_at(&archive)?,
        catalog: OnceLock::new(),
        buffers: Mutex::default(),
        ids: AtomicU64::default(),
        desk: Desk::default(),
        prefix: format!("/{token}/"),
        host: format!("127.0.0.1:{port}"),
        pages: pages.clone(),
        cache: cache_for(cache, &archive)?,
        kept: cache.clone(),
        archive,
    };
    println!("{}", json!({ "port": port, "token": token }));
    std::thread::spawn(|| {
        let _ = std::io::stdin().read_to_end(&mut Vec::new());
        std::process::exit(0);
    });
    // tiny_http counts its idle threads late: of two connections that come at
    // once, one can be queued with no thread left for it, and the page waits for
    // its answer for good. The next connection gets the queue going again.
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(Duration::from_millis(250));
            let _ = TcpStream::connect(("127.0.0.1", port));
        }
    });
    std::thread::scope(|threads| {
        for _ in 0..WORKERS {
            threads.spawn(|| {
                while let Ok(mut request) = server.recv() {
                    let (code, kind, body) = app.answer(&mut request);
                    let header = |k, v| Header::from_bytes(k, v).expect("a plain header");
                    let response = Response::from_data(body)
                        .with_status_code(code)
                        .with_header(header("Content-Type", kind))
                        .with_header(header("Cache-Control", "no-store"));
                    // Whoever asked may have gone.
                    let _ = request.respond(response);
                }
            });
        }
    });
    Ok(())
}
