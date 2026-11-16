export class CommerceError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    options?: { cause?: unknown },
  ) {
    super(code)
    if (options) this.cause = options.cause
    this.name = 'CommerceError'
  }
}
