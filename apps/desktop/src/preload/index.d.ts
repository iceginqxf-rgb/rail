import type { RailApi } from './index'

declare global {
  interface Window {
    rail: RailApi
  }
}
