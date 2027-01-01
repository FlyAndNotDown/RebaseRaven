import { PathLabel } from "@/components/path-label";
import { duplicateFilePaths } from "@/lib/format";
import { depotBase } from "@/lib/p4";

export function changeFilePaths(files: readonly { depotPath: string }[]) {
  return duplicateFilePaths(files.map(file => file.depotPath));
}

export function ChangeFilePath({ path, label }: { path: string; label?: string }) {
  return <PathLabel path={label ?? depotBase(path)} title={path} className="flex-1" />;
}

export function P4StreamName({ path }: { path: string }) {
  return <PathLabel path={path} className="max-w-[60%] text-[11px] text-muted-foreground" />;
}

export function ShelfFilePath({ path, directory }: { path: string; directory: string }) {
  return <PathLabel path={path.slice(directory.length)} title={path} className="flex-1 text-[11px]" />;
}
