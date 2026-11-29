import type { LibraryApi } from '../shared/types'
declare global {
  interface Window {
    libraryApi: LibraryApi
  }
}
