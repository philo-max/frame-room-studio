import JSZip from 'jszip';
import type { Project } from './model';

function escapeCsv(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

async function decodeImage(blob: Blob): Promise<void> {
  const bitmap = await createImageBitmap(blob);
  bitmap.close();
}

function prepareShots(project: Project) {
  if (project.shots.length === 0) throw new Error('工程中没有可导出的镜头。');

  const numbers = new Set<number>();
  for (const { number } of project.shots) {
    if (!Number.isSafeInteger(number) || number < 1) {
      throw new Error(`镜头编号 ${number} 无效：请输入大于零的安全正整数。`);
    }
    if (numbers.has(number)) throw new Error(`镜头编号 ${number} 重复，请修改后再导出。`);
    numbers.add(number);
  }

  return [...project.shots].sort((a, b) => a.number - b.number).map((shot) => {
    const { number, selectedId } = shot;
    const dialogue = shot.dialogue.trim();
    if (!dialogue) throw new Error(`镜头 ${number} 缺少解说台词。`);
    if (!selectedId || !shot.candidateIds.includes(selectedId)) {
      throw new Error(`镜头 ${number} 尚未选中候选图。`);
    }
    const asset = Object.hasOwn(project.assets, selectedId) ? project.assets[selectedId] : undefined;
    if (!asset) throw new Error(`镜头 ${number} 选中的候选图已丢失，请重新选择。`);

    const extension = asset.mime === 'image/png' ? 'png' : asset.mime === 'image/jpeg' ? 'jpg' : null;
    if (!extension) throw new Error(`镜头 ${number} 的候选图格式不受支持，请选用 PNG 或 JPEG。`);
    if (!(asset.blob instanceof Blob) || asset.blob.size === 0) {
      throw new Error(`镜头 ${number} 的候选图已损坏，请重新选择图片。`);
    }
    const filename = `${String(number).padStart(3, '0')}.${extension}`;
    return { number, dialogue, filename, blob: asset.blob };
  });
}

export async function buildStoryboardZip(
  project: Project,
  decode: (blob: Blob) => Promise<void> = decodeImage,
): Promise<Blob> {
  const shots = prepareShots(project);
  const zip = new JSZip();
  const rows = ['镜头编号,解说台词,图片文件名'];

  for (const { number, dialogue, filename, blob } of shots) {
    let bytes: ArrayBuffer;
    try {
      await decode(blob);
      bytes = await blob.arrayBuffer();
    } catch (cause) {
      throw new Error(`镜头 ${number} 的候选图已损坏或无法读取，请重新选择图片。`, { cause });
    }
    zip.file(`images/${filename}`, bytes);
    rows.push(`${number},${escapeCsv(dialogue)},${filename}`);
  }

  zip.file('storyboard.csv', `${rows.join('\r\n')}\r\n`);
  return zip.generateAsync({ type: 'blob', mimeType: 'application/zip' });
}
