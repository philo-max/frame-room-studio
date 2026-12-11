export type PipelineAction = 'full' | 'tts' | 'assemble' | 'comfy_image' | 'comfy_i2v' | 'veo';
export type TtsBackend = 'edge' | 'indextts' | 'cosyvoice' | 'minimax';

export type DesktopServiceStatus = {
  python: { ok: boolean; version: string };
  ffmpeg: { ok: boolean; version: string };
  comfyui: boolean;
  indextts: boolean;
  cosyvoice: boolean;
  hasGeminiKey: boolean;
  hasMinimaxKey: boolean;
  pipelineRoot: string;
  runsRoot: string;
};

export type PipelineShotInput = {
  id: string;
  number: number;
  dialogue: string;
  action: string;
  prompt: string;
  imageMime?: string;
  imageBytes?: Uint8Array;
  audioName?: string;
  audioBytes?: Uint8Array;
};

export type PipelineRunPayload = {
  action: PipelineAction;
  backend: TtsBackend;
  dryRun: boolean;
  episodeTitle: string;
  episodeKey: string;
  shots: PipelineShotInput[];
};

export type PipelineLogEntry = {
  stream: 'stdout' | 'stderr' | 'info';
  text: string;
  timestamp: number;
};

export type PipelineGeneratedAudio = {
  shotId: string;
  name: string;
  bytes: Uint8Array;
  duration: number;
};

export type PipelineRunResult = {
  ok: boolean;
  cancelled?: boolean;
  exitCode?: number;
  error?: string;
  workDir?: string;
  outputVideoPath?: string;
  generatedAudio?: PipelineGeneratedAudio[];
};

export type FrameRoomDesktopBridge = {
  isDesktop: boolean;
  checkServices: () => Promise<DesktopServiceStatus>;
  runPipeline: (payload: PipelineRunPayload) => Promise<PipelineRunResult>;
  cancelPipeline: () => Promise<{ cancelled: boolean }>;
  openPath: (targetPath: string) => Promise<{ ok: boolean; error?: string }>;
  revealPath: (targetPath: string) => Promise<{ ok: boolean; error?: string }>;
  onPipelineLog: (listener: (entry: PipelineLogEntry) => void) => () => void;
};

declare global {
  interface Window {
    frameRoomDesktop?: FrameRoomDesktopBridge;
  }
}

export function getDesktopBridge(): FrameRoomDesktopBridge | null {
  return window.frameRoomDesktop?.isDesktop ? window.frameRoomDesktop : null;
}
