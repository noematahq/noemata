import { isRecord } from './is_record.ts';
/** An SVG file path, or one SVG file path per color mode. */
export type IconFile = string | { light: string; dark: string };

/** A Lucide or OpenTelemetry language icon name, or SVG files. */
export type IconSource = string | { file: IconFile };

/** Returns whether `value` has the shape of an {@link IconSource}. */
export function isIconSource(value: unknown): value is IconSource {
  if (typeof value === 'string') {
    return true;
  }
  if (!isRecord(value)) {
    return false;
  }
  const { file } = value;
  return (
    typeof file === 'string' ||
    (isRecord(file) && typeof file.light === 'string' && typeof file.dark === 'string')
  );
}

/** The icon with each file path replaced by `resolve(path)`. */
export function mapIconFiles(icon: IconSource, resolve: (path: string) => string): IconSource {
  if (typeof icon === 'string') {
    return icon;
  }
  const { file } = icon;
  return {
    file:
      typeof file === 'string'
        ? resolve(file)
        : { light: resolve(file.light), dark: resolve(file.dark) },
  };
}

/** The file paths an icon names, empty for an icon name. */
export function iconFilePaths(icon: IconSource): string[] {
  if (typeof icon === 'string') {
    return [];
  }
  const { file } = icon;
  return typeof file === 'string' ? [file] : [file.light, file.dark];
}
