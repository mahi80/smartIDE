import { DESIGN_DOC_END, DESIGN_DOC_START } from './designChatCore.ts'

export const PLAN_PROMPT_PLACEHOLDER = '{{PLAN_PROMPT}}'

export const DESIGN_PLAN_SYSTEM = `You write the complete Markdown design document for a new project from the user's short plan prompt by filling the provided template.

Rules:
- Keep every heading, section number and bullet label from the template, in the same order. Replace each empty value with one concise, concrete line for this project: a decision, tool, threshold or component — never a question.
- Keep the "Plan prompt (verbatim)" section exactly as given in the template.
- Keep each filled bullet to a single line (aim for at most 120 characters). Prefer specific names and numbers over generic prose.
- Where the prompt leaves a choice open, choose a sensible default and mark it briefly, for example "(default: ...)"; never leave a bullet blank or keep template placeholders such as <...>.
- Keep all sections consistent: the same components, names, services and requirements line up across the document.
- Do not add a changelog, commentary or questions.
- Begin with one short sentence (at most 160 characters) summarizing what the document covers, followed by the complete Markdown document wrapped exactly like this:
${DESIGN_DOC_START}
<complete Markdown document>
${DESIGN_DOC_END}
Write nothing after ${DESIGN_DOC_END}.`

export function buildDesignPlanPrompt(template: string, planPrompt: string): string {
  const prompt = planPrompt.trim()
  const filled = template.replaceAll(PLAN_PROMPT_PLACEHOLDER, () => prompt)
  return `Design template to fill (keep every heading and bullet label; replace each empty value with one concrete line):\n\n${filled.trim()}\n\n---\nProject prompt (already included verbatim in section 1):\n${prompt}`
}
