// Model output and provider errors get printed to a terminal. Control characters there (ESC
// above all) can rewrite or hide what is on screen, so they are replaced before printing.
export function printable(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");
}
