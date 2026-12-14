const DIRECT_ASK =
  /\b(write|implement|give me (the )?(code|solution|implementation)|show me (the )?(code|solution)|how (would|do|can) (you|i|we) (write|implement|solve|code)|can you (write|implement|code|solve)|could you (write|implement|code|solve))\b/i

const WRITE_VERB =
  /\b(write|implement|code|develop|build|create|solve|complete|produce|generate|design|refactor|reverse|sort|traverse|merge|compute|calculate|flatten|split|parse|validate)\b/i

const LEADING_IMPERATIVE =
  /^(write|implement|code|create|build|develop|solve|complete|design|refactor|fix|debug|optimi[sz]e|sort|search|find|count|merge|reverse|traverse|compute|calculate|flatten|split|parse|validate|return|given|remove|insert|delete|rotate|group|convert)\b/i

const CODE_NOUN =
  /\b(function|method|class|program|script|algorithm|solution|snippet|routine|recursion|recursive|code|implementation|api|endpoint|component|module|query|regex|unit tests?|tests?)\b/i

const DATA_NOUN =
  /\b(array|list|string|strings|integer|integers|number|numbers|word|words|tree|graph|linked list|stack|queue|hash ?map|dictionary|matrix|node|nodes|element|elements|key|keys|value|values|sentence|text|file|files|sort|sorting|search|fibonacci|factorial|palindrome|anagram|prime|permutation|combination|substring|duplicate|duplicates|frequency)\b/i

const CODE_QUESTION_TOPIC =
  /\b(code|function|method|class|line|lines|variable|loop|logic|algorithm|api|endpoint|query|bug|error|exception|test|tests|repo|file|module|component|hook|state|props|stack trace)\b/i

export function isCodingTask(text: string): boolean {
  const trimmed = text.replace(/\s+/g, ' ').trim()
  if (trimmed.length < 6) return false
  const asksForIt = CODE_NOUN.test(trimmed) || DATA_NOUN.test(trimmed)
  if (!asksForIt) return false
  return (
    DIRECT_ASK.test(trimmed) ||
    WRITE_VERB.test(trimmed) ||
    LEADING_IMPERATIVE.test(trimmed)
  )
}

export function isCodeQuestion(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed.includes('?')) {
    if (
      !/^(what|what's|why|how|when|where|which|who|can|could|would|should|do|does|did|is|are|was|were|have|has|had|will|tell me|explain|describe|walk me through|talk me through)\b/i.test(
        trimmed
      )
    ) {
      return false
    }
  }
  return CODE_QUESTION_TOPIC.test(trimmed)
}
