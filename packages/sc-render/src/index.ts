// @veelume/sc-render: Star Citizen items drawn the way the game's inventory
// shows them, with three.js. Framework-free; the host supplies a
// `RenderSource` (`@veelume/sc-render/tauri` for the Tauri plugin) and the
// `SceneItem` to draw. A Svelte viewport is at `@veelume/sc-render/svelte`.
export { posedVertices, type Looks } from './assemble';
export { Cell, type CellOptions, type CellView, type ToneMap } from './cell';
export {
	Library,
	type DecodeKind,
	type MotionChain,
	type MotionData,
	type RenderSource,
	type TextureData,
	type TextureKind,
	type VolumeData
} from './library';
export { type HoloDetail } from './holo-model';
export { type PoseEdit, type PosedBone } from './rig';
export { ShipView, type ShipMode, type ShipViewOptions, type SliceAxis } from './ship';
export { DARK_BAY, STAGES, type Stage, type StageCamera, type StageGlow, type StageLamp, type StagePiece, type StageShade } from './stage';
export { type Palette } from './materials/values';
export { type FrameStats } from './stats';
export { AXIS_LOCKS, VIEW_HINT, bindWheelZoom, viewControls, type AxisLock } from './viewControls';
export type * from './types';
