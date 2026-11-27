export function createDataPreparation(config: {
  businessRoot: string
  stateDir: string
  python: string
  registry: 'mashang'
  definitions: { id: string; path: string }[]
}): {
  ensure(requirements: { datasets: string[]; definitions: string[] }, options: {
    signal: AbortSignal
    copyOnly: true
  }): Promise<{ snapshot?: { directory: string }; warnings?: string[] }>
}
