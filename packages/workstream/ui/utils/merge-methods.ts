import type { MessageKey } from '../i18n/translate';
import type { MergeMethodUi } from '../types';

export const MERGE_METHOD_KEYS: Record<MergeMethodUi, { labelKey: MessageKey; subKey: MessageKey }> = {
  squash: { labelKey: 'prs.method.squash', subKey: 'prs.method.squashSub' },
  merge: { labelKey: 'prs.method.merge', subKey: 'prs.method.mergeSub' },
  rebase: { labelKey: 'prs.method.rebase', subKey: 'prs.method.rebaseSub' },
};
