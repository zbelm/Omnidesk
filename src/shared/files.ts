export const FILES_EVENT_CHANNEL = 'files:event'
/** Pushed (debounced) when files in the watched project change on disk. */
export interface FilesPush { projectId: string; paths: string[] }

export type ArtifactKind = 'html' | 'markdown' | 'code' | 'image' | 'pdf' | 'data' | 'other'
export const MAX_EDIT_BYTES = 2 * 1024 * 1024
/** Extensions OmniDesk will hand to the operating system's default app. Executables and scripts are deliberately absent. */
export const OPENABLE_EXTERNALLY = ['.html', '.htm', '.pdf', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.txt', '.md', '.json', '.csv']
