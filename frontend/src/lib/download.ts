/** Save a blob as a file in the browser. Nothing leaves the device. */
function saveBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Save text as a file in the browser. Nothing leaves the device. */
export function downloadTextFile(filename: string, text: string, mimeType: string): void {
  saveBlob(filename, new Blob([text], { type: `${mimeType};charset=utf-8` }));
}

/** Save binary data as a file in the browser. Nothing leaves the device. */
export function downloadBytesFile(
  filename: string,
  bytes: Uint8Array,
  mimeType: string,
): void {
  const copy = new Uint8Array(bytes);
  saveBlob(filename, new Blob([copy], { type: mimeType }));
}
