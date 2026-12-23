// CLI boundary probe: importing this file leaves a mark. The CLI must refuse it without importing it.
(globalThis as {evalSideEffect?:boolean}).evalSideEffect = true
export function createTransport() { throw new Error('must never be called') }
