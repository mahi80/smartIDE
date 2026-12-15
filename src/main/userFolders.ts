import { app } from 'electron'
import { homedir } from 'node:os'

/**
 * A user folder for dialog defaults. On Windows app.getPath('documents') and
 * 'downloads' throw when the known folder does not exist (removed, or broken by
 * a redirect), so fall back to the home folder rather than failing the action.
 */
export function userFolder(name: 'documents' | 'downloads'): string {
  try {
    return app.getPath(name)
  } catch {
    try {
      return app.getPath('home')
    } catch {
      return homedir()
    }
  }
}
