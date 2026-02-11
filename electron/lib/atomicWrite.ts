import { writeFile, rm, rename } from 'fs/promises'
import { parse, join } from 'path'

/**
 * Write JSON data atomically to a file using temp-file + rename pattern.
 * Prevents data corruption if the write is interrupted.
 */
export async function writeJsonAtomic(
  filePath: string,
  data: Record<string, unknown>
): Promise<void> {
  const directory = parse(filePath).dir
  const baseName = parse(filePath).base
  const tempPath = join(
    directory,
    `.${baseName}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
  )
  try {
    await writeFile(tempPath, JSON.stringify(data, null, 2))
    await rename(tempPath, filePath)
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {})
    throw error
  }
}
