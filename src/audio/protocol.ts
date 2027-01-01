import type { EngineCommand, EngineStatus } from '@core'

/** Name the worklet registers under; shared by both sides of the thread boundary. */
export const PROCESSOR_NAME = 'sfx-engine'

/** Main thread -> audio thread. */
export type HostMessage = { readonly kind: 'command'; readonly command: EngineCommand } | { readonly kind: 'prepare' }

/** Audio thread -> main thread. */
export type WorkletMessage =
  | { readonly kind: 'status'; readonly status: EngineStatus; readonly audioTime?: number }
  | { readonly kind: 'clock'; readonly clock: Pick<EngineStatus, 'tempo' | 'playing' | 'beat' | 'countIn' | 'run' | 'lap'>; readonly audioTime: number }
  /**
   * The engine has prepared. `performanceNow` is what `typeof performance.now` reads in the worklet's global scope (`'function'` or
   * `'undefined'`), recorded for the build budget, which counts work because the scope has no clock (I4a decision 3).
   */
  | { readonly kind: 'ready'; readonly performanceNow?: string }
  | { readonly kind: 'preparation-error'; readonly message: string }
