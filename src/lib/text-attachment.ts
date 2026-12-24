export const AUTO_ATTACH_PASTE_CHARS = 15_000;
export const SIDE_QUESTION_MAX_CHARS = 50_000;
export const STEER_MAX_CHARS = 50_000;
export const MAIN_CHAT_MAX_CHARS = 100_000;

export function createPastedTextFile(text: string): File {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return new File([text], `pasted-${stamp}.txt`, { type: 'text/plain;charset=utf-8' });
}
