import type { TaskRecord, WorkstreamState } from '../types.js';
import { taskLabel } from '../task-label.js';

// Stored IDs and public labels share a namespace in prose. A native TASK-1 may
// also name a GH-1 on the board, even after the board has been disconnected.
export class TaskReferences {
  private readonly aliases = new Map<string, string | null>();

  constructor(private readonly project: WorkstreamState['githubProject']) {}

  private add(ref: string, id: string) {
    const key = ref.toLowerCase();
    const previous = this.aliases.get(key);
    this.aliases.set(key, previous === undefined || previous === id ? id : null);
  }

  register(task: TaskRecord) {
    this.add(task.id, task.id);
    const issue = task.githubIssue;
    if (!issue) return;
    const full = issue.owner + '/' + issue.repo + '#' + issue.number;
    this.add(full, task.id);
    // Unbinding clears owner/repo. We can no longer rule out a previous
    // TASK-N label, so keep it as a potential collision with a native ID.
    if (!this.project?.owner || !this.project.repo) {
      this.add('TASK-' + issue.number, task.id);
      return;
    }
    const label = taskLabel(task, { ...this.project, enabled: true });
    if (label !== full) {
      this.add(label, task.id);
      this.add('#' + issue.number, task.id);
    }
  }

  // A null entry vetoes the whole record. Never fall back from an unknown
  // qualified Issue to the same number in the bound repository.
  *inText(text: string): Generator<string | null> {
    const references = /(?<![\w.-])([\w.-]+\/[\w.-]+)(?:#|\/issues\/)(\d+)|#\d+|(?<![a-z0-9])(?:(?:TASK|MILE|DRAFT|GH(?:-[\w-]+)?)-\d+|wrk_\w+)(?![a-z0-9])/gi;
    for (const [match, repo, number] of text.matchAll(references)) {
      if (!repo && match.startsWith('wrk_')) yield match;
      else yield this.aliases.get((repo ? repo + '#' + number : match).toLowerCase()) ?? null;
    }
  }
}
