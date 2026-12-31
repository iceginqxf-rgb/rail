export const CODEX_SERVICE_TIERS = ['fast', 'ultrafast', 'flex'] as const;
export type CodexServiceTier = typeof CODEX_SERVICE_TIERS[number];

// 按 Worker CLI 判断能力，与当前宿主无关。
const providersWithServiceTier = new Set(['codex']);

export function supportsServiceTier(provider: string): boolean {
  return providersWithServiceTier.has(provider);
}

export function serviceTierFields(provider: string, serviceTier?: CodexServiceTier) {
  return supportsServiceTier(provider) && serviceTier ? { serviceTier } : {};
}
