declare module 'vitest' {
  export interface ProvidedContext {
    /** Run the visual snapshots (vitest.config.ts). */
    visual: boolean
  }
}

export {}
