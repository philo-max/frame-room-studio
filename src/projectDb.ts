import { openDB, type DBSchema } from 'idb';
import type { Project } from './model';

interface ProjectDatabase extends DBSchema {
  projects: { key: 'active'; value: Project };
}

function openProjectDb() {
  return openDB<ProjectDatabase>('manga-canvas', 1, {
    upgrade(database) {
      database.createObjectStore('projects');
    },
  });
}

function checkVersion(project: Project): void {
  const version = project?.version;
  if (version !== 1) throw new Error(`不支持的工程版本：${String(version)}`);
}

export async function loadProject(): Promise<Project | null> {
  const database = await openProjectDb();
  try {
    const project = await database.get('projects', 'active');
    if (project === undefined) return null;
    checkVersion(project);
    return project;
  } finally {
    database.close();
  }
}

export async function saveProject(project: Project): Promise<void> {
  checkVersion(project);
  const database = await openProjectDb();
  try {
    await database.put('projects', project, 'active');
  } finally {
    database.close();
  }
}
