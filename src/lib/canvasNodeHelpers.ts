export const MAX_NODE_TITLE_LENGTH = 80;

export type NodeTitleValidationResult =
  | { ok: true; title: string }
  | { ok: false; error: string };

export function validateNodeTitle(raw: string): NodeTitleValidationResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'O nome não pode ficar vazio.' };
  }

  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return {
        ok: false,
        error: 'O nome contém caracteres de controle inválidos.',
      };
    }
  }

  if (trimmed.length > MAX_NODE_TITLE_LENGTH) {
    return {
      ok: false,
      error: `O nome deve ter no máximo ${MAX_NODE_TITLE_LENGTH} caracteres.`,
    };
  }

  return { ok: true, title: trimmed };
}
