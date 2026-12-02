import type { SharedProject } from '../../core/contracts/domain';
import { fuzzyScore } from './fuzzy';

/**
 * Projects shared with the person that match the query, best first. They live in other workspaces, so the
 * workspace search never returns them; hidden ones are included, which is how they stay reachable. The
 * name counts fully, the key and the owning workspace's name half.
 */
export function matchSharedProjects(
  projects: readonly SharedProject[],
  query: string,
  limit = 6,
): SharedProject[] {
  const q = query.trim();
  if (!q) return [];
  return projects
    .map((project) => ({
      project,
      score: Math.max(
        fuzzyScore(project.name, q),
        fuzzyScore(`${project.key} ${project.workspace.name} ${project.workspace.slug}`, q) * 0.5,
      ),
    }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.project);
}
