export type ImageMime = 'image/png' | 'image/jpeg';

export type Asset = {
  id: string;
  name: string;
  mime: ImageMime;
  blob: Blob;
};

export type Shot = {
  id: string;
  number: number;
  framing: string;
  action: string;
  dialogue: string;
  prompt: string;
  referenceIds: string[];
  candidateIds: string[];
  selectedId: string | null;
  position: { x: number; y: number };
};

export type Project = {
  version: 1;
  shots: Shot[];
  assets: Record<string, Asset>;
  referenceAssetIds: string[];
};

export function emptyProject(): Project {
  return { version: 1, shots: [], assets: {}, referenceAssetIds: [] };
}

export function addShot(project: Project): Project {
  const index = project.shots.length;
  const maxNumber = index === 0 ? 0 : project.shots.reduce((max, shot) => Math.max(max, shot.number), -Infinity);
  const shot: Shot = {
    id: crypto.randomUUID(),
    number: maxNumber + 1,
    framing: '',
    action: '',
    dialogue: '',
    prompt: '',
    referenceIds: [],
    candidateIds: [],
    selectedId: null,
    position: { x: 40 + (index % 4) * 320, y: 40 + Math.floor(index / 4) * 340 },
  };
  return { ...project, shots: [...project.shots, shot] };
}

export function updateShot(project: Project, id: string, patch: Partial<Omit<Shot, 'id'>>): Project {
  const index = project.shots.findIndex((shot) => shot.id === id);
  const current = project.shots[index];
  if (!current) return project;

  const shots = [...project.shots];
  shots[index] = { ...current, ...patch, id: current.id };
  return { ...project, shots };
}
