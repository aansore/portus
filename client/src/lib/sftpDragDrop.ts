export interface DroppedUploadFile {
  file: File;
  relativePath: string;
}

export interface DroppedUploadBatch {
  files: DroppedUploadFile[];
  emptyDirs: string[];
}

export interface PortusDragEntry {
  path: string;
  name: string;
  isDir: boolean;
}

interface FileSystemEntryLike {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
}

interface FileSystemFileEntryLike extends FileSystemEntryLike {
  isFile: true;
  file(
    successCallback: (file: File) => void,
    errorCallback?: (err: unknown) => void
  ): void;
}

interface FileSystemDirectoryReaderLike {
  readEntries(
    successCallback: (entries: FileSystemEntryLike[]) => void,
    errorCallback?: (err: unknown) => void
  ): void;
}

interface FileSystemDirectoryEntryLike extends FileSystemEntryLike {
  isDirectory: true;
  createReader(): FileSystemDirectoryReaderLike;
}

function sanitizeRelativeSegments(rawPath: string): string[] {
  return rawPath
    .replace(/\\/g, "/")
    .split("/")
    .map((seg) => seg.trim())
    .filter((seg) => seg.length > 0 && seg !== "." && seg !== "..");
}

export function normalizeRelativeUploadPath(
  remoteBase: string,
  relativePath: string
): string {
  const segs = sanitizeRelativeSegments(relativePath);
  const baseClean =
    !remoteBase || remoteBase === "/"
      ? ""
      : remoteBase.replace(/\\/g, "/").replace(/\/+$/, "");
  if (segs.length === 0) {
    return baseClean || "/";
  }
  return `${baseClean}/${segs.join("/")}`;
}

export function isDroppedUploadBatch(
  input: FileList | File[] | DroppedUploadBatch
): input is DroppedUploadBatch {
  return (
    typeof input === "object" &&
    input !== null &&
    "files" in input &&
    "emptyDirs" in input &&
    Array.isArray((input as DroppedUploadBatch).files) &&
    Array.isArray((input as DroppedUploadBatch).emptyDirs)
  );
}

function readAllDirectoryEntries(
  reader: FileSystemDirectoryReaderLike
): Promise<FileSystemEntryLike[]> {
  return new Promise((resolve, reject) => {
    const out: FileSystemEntryLike[] = [];
    const readNext = () => {
      reader.readEntries(
        (batch) => {
          if (!batch || batch.length === 0) {
            resolve(out);
            return;
          }
          out.push(...batch);
          readNext();
        },
        (err) => reject(err)
      );
    };
    readNext();
  });
}

function readFileEntry(entry: FileSystemFileEntryLike): Promise<File> {
  return new Promise((resolve, reject) => {
    entry.file(resolve, reject);
  });
}

async function walkFileSystemEntry(
  entry: FileSystemEntryLike,
  prefix: string,
  batch: DroppedUploadBatch
): Promise<void> {
  const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
  if (entry.isFile) {
    const file = await readFileEntry(entry as FileSystemFileEntryLike);
    batch.files.push({ file, relativePath: rel });
    return;
  }
  if (entry.isDirectory) {
    const dirEntry = entry as FileSystemDirectoryEntryLike;
    const children = await readAllDirectoryEntries(dirEntry.createReader());
    if (children.length === 0) {
      batch.emptyDirs.push(rel);
      return;
    }
    for (const child of children) {
      await walkFileSystemEntry(child, rel, batch);
    }
  }
}

export async function extractDroppedWebItems(
  dataTransfer: Pick<DataTransfer, "items" | "files">
): Promise<DroppedUploadBatch> {
  const batch: DroppedUploadBatch = { files: [], emptyDirs: [] };
  const items = dataTransfer.items ? Array.from(dataTransfer.items) : [];
  const entries: FileSystemEntryLike[] = [];

  for (const item of items) {
    if (item.kind !== "file") continue;
    const getter = (
      item as unknown as { webkitGetAsEntry?: () => FileSystemEntryLike | null }
    ).webkitGetAsEntry;
    if (typeof getter === "function") {
      const entry = getter.call(item);
      if (entry) {
        entries.push(entry);
      }
    }
  }

  if (entries.length > 0) {
    for (const entry of entries) {
      await walkFileSystemEntry(entry, "", batch);
    }
    return batch;
  }

  return extractInputFilesWithRelativePaths(dataTransfer.files || []);
}

export function extractInputFilesWithRelativePaths(
  files: FileList | File[]
): DroppedUploadBatch {
  const batch: DroppedUploadBatch = { files: [], emptyDirs: [] };
  for (const file of Array.from(files)) {
    const relRaw =
      (file as File & { webkitRelativePath?: string }).webkitRelativePath || "";
    const segs = sanitizeRelativeSegments(relRaw || file.name);
    const relativePath = segs.length > 0 ? segs.join("/") : file.name;
    batch.files.push({ file, relativePath });
  }
  return batch;
}

export function hitTestPane(
  position: { x: number; y: number },
  dpr: number,
  rect: { left: number; top: number; right: number; bottom: number } | null
): boolean {
  if (!rect) return false;
  const scale = dpr > 0 ? dpr : 1;
  const logicalX = position.x / scale;
  const logicalY = position.y / scale;
  return (
    logicalX >= rect.left &&
    logicalX <= rect.right &&
    logicalY >= rect.top &&
    logicalY <= rect.bottom
  );
}

export function buildPortusDragPayload(entries: PortusDragEntry[]): string {
  return JSON.stringify(entries);
}

export function parsePortusDragPayload(raw: string): PortusDragEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: PortusDragEntry[] = [];
    for (const item of parsed) {
      if (typeof item === "string") {
        const name = item.split(/[\\/]/).filter(Boolean).pop() ?? item;
        out.push({ path: item, name, isDir: false });
      } else if (
        item &&
        typeof item === "object" &&
        typeof (item as PortusDragEntry).path === "string"
      ) {
        const entry = item as Partial<PortusDragEntry>;
        const p = entry.path!;
        const name =
          entry.name || p.split(/[\\/]/).filter(Boolean).pop() || "item";
        out.push({ path: p, name, isDir: Boolean(entry.isDir) });
      }
    }
    return out;
  } catch {
    return [];
  }
}
