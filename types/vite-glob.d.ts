// Vite's import.meta.glob, as app/layout.tsx uses it: the matching files' paths as keys, each with a
// loader that is never called there. (The whole of "vite/client" is not referenced: the app does not
// use its other additions.)
interface ImportMeta {
  glob(patterns: string | readonly string[]): Record<string, () => Promise<unknown>>;
}
