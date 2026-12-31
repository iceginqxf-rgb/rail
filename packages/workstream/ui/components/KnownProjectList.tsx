import type { KnownProjectSummary } from '../types';

export function KnownProjectList({
  title,
  projects,
  onSelect,
}: {
  title: string;
  projects: KnownProjectSummary[];
  onSelect: (workspaceRoot: string) => void;
}) {
  if (projects.length === 0) return null;
  return (
    <div className="ws-known-projects">
      <div className="ws-known-projects-title">{title}</div>
      <div className="ws-known-projects-list">
        {projects.map((project) => (
          <button
            key={project.workspaceRoot}
            type="button"
            className="ws-known-project"
            title={project.workspaceRoot}
            onClick={() => onSelect(project.workspaceRoot)}
          >
            <span className="ws-known-project-name">{project.title}</span>
            <span className="ws-known-project-path ws-mono">{project.workspaceRoot}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
