/** Raster images the viewer shows (as VS Code's image preview). SVG stays a text file. */
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'jpe', 'jfif', 'gif', 'webp', 'bmp', 'ico', 'avif', 'apng', 'tif', 'tiff', 'heic']);

export function isImagePath(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 && IMAGE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

/** Excel workbooks, shown as tables. The old and the binary format only say what to do. */
export const isExcelPath = (path: string): boolean => /\.(xlsx|xlsm|xltx|xltm|xlsb|xls)$/i.test(path);

const MIME: Record<string, string> = {
  png: 'image/png',
  apng: 'image/apng',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jpe: 'image/jpeg',
  jfif: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  avif: 'image/avif',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  heic: 'image/heic',
};

export function imageMime(path: string): string {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  return MIME[ext] ?? 'application/octet-stream';
}

export function imageType(path: string): string {
  const ext = path.slice(path.lastIndexOf('.') + 1).toUpperCase();
  return ext === 'JPEG' || ext === 'JPE' || ext === 'JFIF' ? 'JPG' : ext === 'TIF' ? 'TIFF' : ext;
}
