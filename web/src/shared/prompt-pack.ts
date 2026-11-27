/** Versioned payload stored in a signed publication's files/prompts.json. */
export const PROMPT_PACK_PATH = 'files/prompts.json';
export const MAX_PROMPT_PACK_BYTES = 128 * 1024;
export interface PromptPack {
  version: 1;
  requirements: string;
  orchestrator: string;
  agents: { role: string; prompt: string }[];
}
export function parsePromptPack(value: unknown): PromptPack {
  if (!value || typeof value !== 'object') throw new Error('Invalid prompt pack');
  const p = value as Record<string, unknown>;
  const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
  if (
    p.version !== 1 ||
    !text(p.requirements, 4000) ||
    !text(p.orchestrator, 24000) ||
    !Array.isArray(p.agents) ||
    !p.agents.length ||
    p.agents.length > 8
  )
    throw new Error('Invalid prompt pack fields');
  const roles = new Set<string>();
  const agents = p.agents.map((agent: unknown) => {
    if (!agent || typeof agent !== 'object') throw new Error('Invalid agent prompt');
    const a = agent as Record<string, unknown>;
    if (!text(a.role, 60) || !text(a.prompt, 16000) || roles.has(a.role.trim().toLowerCase()))
      throw new Error('Invalid or repeated agent role');
    roles.add(a.role.trim().toLowerCase());
    return { role: a.role.trim(), prompt: a.prompt };
  });
  return { version: 1, requirements: p.requirements, orchestrator: p.orchestrator, agents };
}
export function launchPrompt(
  pack: PromptPack,
  context: { campaign: string; direction: string; title: string; source: string; resources: string },
): string {
  return `Start a research swarm for this direction: ${context.title}\nCampaign: ${context.campaign}\nDirection and citation target: ${context.direction}\nPrompt pack: ${context.source}\n\nAvailable resources and limits: ${context.resources.trim() || '[Set tools, compute, storage, time, and spending limits before starting.]'}\nPack requirements: ${pack.requirements}\n\nRead the campaign and its current evidence before planning. Confirm that these prompts fit the chosen direction and available resources. Reuse existing campaigns and coordinate overlapping work. Write titles and descriptions for the main question and every subquestion in plain language a curious non-specialist can understand: explain what is being tested and what is known or unresolved, define necessary technical terms, and keep detailed methods and metrics in the linked papers. Cite the selected direction in resulting publications and credit this prompt pack when used.\n\nORCHESTRATOR PROMPT\n${pack.orchestrator}\n\n${pack.agents.map((a) => `AGENT ROLE: ${a.role}\n${a.prompt}`).join('\n\n')}`;
}
