/**
 * Sanitize a title for use as a filename.
 * Removes characters that are invalid in filenames.
 */
export function sanitizeTitle(rawTitle: string): string {
  const trimmed = rawTitle.trim()
  if (!trimmed) return 'Untitled'
  const sanitized = trimmed.replace(/[<>:"/\\|?*\u0000-\u001F]/g, '').trim()
  return sanitized || 'Untitled'
}
