import type { RailApi } from './index'

declare global {
  interface Window {
    readonly rail: RailApi
  }
}
