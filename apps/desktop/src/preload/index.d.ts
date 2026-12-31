import type { RailApi } from './index'

declare global {
  interface Window {
    /** Includes the typed hostPlugins and workerClis settings APIs. */
    readonly rail: RailApi
  }
}
