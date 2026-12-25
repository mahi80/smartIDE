export type DesignChatMode = 'auto' | 'ask' | 'revise'
export type ResolvedDesignChatMode = 'answer' | 'revise'

const CHANGE_VERBS =
  /\b(add|adds|adding|change|changes|changing|update|updates|updating|remove|removes|removing|delete|deletes|deleting|rename|renames|renaming|replace|replaces|replacing|make|makes|making|ensure|ensures|tighten|tightens|include|includes|including|support|supports|rewrite|rewrites|revise|revises|fix|fixes|fixing|adjust|adjusts|drop|drops|set|sets|switch|switches|move|moves|document|documents|record|records|introduce|introduces|implement|implements|refactor|refactors|redesign|redesigns|extend|extends|reduce|reduces|increase|increases|clarify|clarifies|specify|specifies|define|defines|expand|expands|trim|trims|split|splits|merge|merges|convert|converts|migrate|migrates|enforce|enforces|require|requires|avoid|avoids|prevent|prevents|allow|allows|keep|keeps|generate|generates|write|writes|create|creates|turn|turns)\b/i

const POLITE_PREFIX =
  /^(?:please\s+|kindly\s+)?(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?|(?:i\s+(?:want|need)\s+you\s+to\s+)|(?:we\s+(?:need|want)\s+to\s+)|(?:let'?s\s+))?/i

const QUESTION_START =
  /^(?:what|where|which|who|whom|whose|when|why|how|does|do|did|is|are|was|were|has|have|had|can|could|should|would|will|explain|describe|show|list|find|trace|summarize|summarise|tell\s+me|help\s+me\s+understand|walk\s+me\s+through|review|check|inspect|compare|confirm|verify|give\s+me)\b/i

export function classifyDesignChatMode(
  instruction: string,
  requested: DesignChatMode = 'auto'
): ResolvedDesignChatMode {
  if (requested === 'ask') return 'answer'
  if (requested === 'revise') return 'revise'
  const text = String(instruction ?? '').replace(/\s+/g, ' ').trim()
  if (!text) return 'revise'

  const request = text.match(POLITE_PREFIX)?.[0] ?? ''
  const rest = text.slice(request.length).trim()
  const startsWithChangeVerb =
    CHANGE_VERBS.test(rest) && new RegExp(`^${CHANGE_VERBS.source}`, 'i').test(rest)
  const politeRequest = request.length > 0 && startsWithChangeVerb

  if (politeRequest) return 'revise'
  const questionText = QUESTION_START.test(text)
    ? text
    : request && QUESTION_START.test(rest)
      ? rest
      : null
  if (questionText) {
    if (
      /^(?:check|review|inspect)\b/i.test(questionText) &&
      /\b(?:and|then)\s+(?:add|update|change|fix|make|ensure|remove|rename|rewrite|revise)\b/i.test(
        questionText
      )
    ) {
      return 'revise'
    }
    return 'answer'
  }
  if (startsWithChangeVerb) return 'revise'
  if (text.endsWith('?') && !CHANGE_VERBS.test(rest)) return 'answer'
  return 'revise'
}
