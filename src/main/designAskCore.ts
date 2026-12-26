import type { DesignAskCoverage, DesignAskItem, DesignSource, LineRange, TaskPoint } from '../shared/types.ts'

const MAX_KEY_REQUIREMENTS = 16
const MAX_REQUIRED_BEHAVIORS = 14
const MAX_ITEM_CHARS = 300
const MAX_EVIDENCE_CHARS = 190

const KEY_SECTION =
  /\b(?:requirements?|deliverables?|scope|objectives?|goals?|constraints?|must[- ]haves?|functional|non[- ]?functional|acceptance|criteria|expected|outputs?|evaluation|rubric|milestones?|success|task|brief|specification|what to build|data|datasets?|inputs?|formats?|apis?|interfaces?|integrations?|stack|technology|tech|tools?|environment)\b/i
const BEHAVIOR_SECTION =
  /\b(?:behaviou?rs?|outcomes?|expected|acceptance|criteria|success|evaluation|eval|rubric|user flows?|workflows?|scenarios?|demos?|deliverables?|functional requirements?|capabilities|what (?:it|the system|the app|the tool) (?:must|should) do|how it works|interactions?|use cases?|tests?|test cases?)\b/i
const SKIP_SECTION =
  /\b(?:background|context|overview|introduction|about|resources?|references?|links?|tips?|hints?|notes?|faq|glossary|appendix|how to submit|submission|license|credits|acknowledg)/i
const DATA_SECTION =
  /\b(?:data|datasets?|inputs?|formats?|files?|outputs?|deliverables?|stack|tech|technology|tools?|constraints?|interfaces?|apis?|integrations?)\b/i

const MODAL =
  /\b(?:must|shall|should|need(?:s|ed)?\s+to|has\s+to|have\s+to|required?|requires?|expected\s+to|ensure|at\s+least|at\s+most|no\s+more\s+than|not\s+exceed|within\s+\d|never|not\s+allowed|prohibited)\b/i

const IMPERATIVE_START =
  /^(?:also\s+|then\s+|and\s+)?(?:build|create|implement|develop|design|write|read|use|ingest|load|import|retrieve|search|rank|rerank|cite|answer|respond|return|refuse|decline|report|compute|calculate|evaluate|test|validate|verify|support|allow|enable|provide|include|expose|call|store|save|persist|track|manage|display|show|print|output|generate|produce|parse|extract|clean|chunk|embed|index|classify|summarize|explain|route|escalate|log|notify|send|receive|upload|download|authenticate|authorize|enforce|prevent|block|handle|monitor|measure|compare|match|filter|sort|limit|accept|reject|update|delete|edit|add|list|view|complete|assign|confirm|approve|review|submit|run|deploy|document|follow|ignore|do\s+not|don't|avoid|keep|ensure|make\s+sure|only|never|always)\b/i

const BEHAVIOR_VERB =
  /\b(?:retriev\w*|search\w*|rank\w*|rerank\w*|cit(?:e|es|ed|ing|ation|ations)|answer\w*|respond\w*|return\w*|refus\w*|declin\w*|abstain\w*|report\w*|comput\w*|calculat\w*|evaluat\w*|test\w*|validat\w*|verif\w*|ingest\w*|load\w*|import\w*|pars\w*|extract\w*|clean\w*|chunk\w*|embed\w*|index\w*|summariz\w*|summaris\w*|classif\w*|categoriz\w*|generat\w*|produc\w*|output\w*|print\w*|display\w*|show\w*|upload\w*|download\w*|creat\w*|add\w*|updat\w*|edit\w*|delet\w*|remov\w*|complet\w*|assign\w*|track\w*|manag\w*|stor\w*|sav\w*|persist\w*|authenticat\w*|authoriz\w*|enforc\w*|prevent\w*|block\w*|detect\w*|flag\w*|notif\w*|send\w*|receiv\w*|rout\w*|escalat\w*|handl\w*|fall(?:s|ing)?\s+back|retr(?:y|ies|ied|ying)|timeout\w*|cach\w*)\b/i

const OUTCOME_PATTERN =
  /\b(?:so that|in order to|outcomes?|expected|expects?|ensure|ensures|within\s+\d|under\s+\d|at least|at most|no more than|not exceed|when .{0,80} then|if .{0,80} then|refus\w*|abstain\w*|unanswerable|grounded|grounding|citations?|accurate|accuracy|precision|recall|f1|score|metrics?|pass(?:es|ed|ing)?|fail(?:s|ed|ing)?|threshold|coverage|latency|throughput|cost|budget|error rate|success rate|pass rate)\b/i

const CONCRETE =
  /(?:[A-Za-z]:\\|(?:[\w.-]+[\\/])+[\w.-]+|\b[\w-]+\.(?:jsonl|json|csv|tsv|pdf|docx?|md|txt|ya?ml|html?|eml|vtt|srt|log)\b|\b\d+(?:\.\d+)?\s*(?:%|ms|s|sec|seconds?|mb|gb|kb|words?|rows?|items?|records?|users?|requests?|rps|qps|minutes?|hours?|days?)\b|\b(?:python|node|typescript|javascript|java|go|rust|react|fastapi|flask|langgraph|postgres(?:ql)?|redis|docker|kubernetes|sqlite|openai|anthropic|claude|gpt)\b)/i

const BRIEF_FILE =
  /^(?:task|brief|brd|prd|assignment|requirements?|spec(?:ification)?|prompt)(?:[-_. ]|\.|$)/i

const DESIGN_BOUNDARY =
  /\b(?:working slice|design document|system design|architecture|functional requirements|non-functional requirements|key decisions|milestones|inferred requirements|low-level design|high-level architecture)\b/i

const REFUSAL_PATTERN =
  /\b(?:refus\w*|declin\w*|abstain\w*|abstention|insufficient\s+(?:evidence|information|context)|not\s+enough\s+(?:evidence|information)|no\s+(?:relevant\s+)?evidence|cannot\s+answer|can['’]?t\s+answer|unable\s+to\s+answer|unanswerable)\b/i

const HELDOUT_PATTERN =
  /\b(?:held[-\s]?out|hold[-\s]?out|test\s+(?:set|split)|eval(?:uation)?\s+(?:set|split))\b/i

const WORD_GROUPS: Record<string, string[]> = {
  retrieve: [
    'retrieve',
    'retrieves',
    'retrieved',
    'retrieving',
    'retrieval',
    'retriever',
    'search',
    'searches',
    'searched',
    'searching',
    'find',
    'finds',
    'finding',
    'lookup',
    'query',
    'queries',
    'querying',
    'fetch',
    'fetches',
    'fetched',
    'fetching',
    'recall'
  ],
  cite: [
    'cite',
    'cites',
    'cited',
    'citing',
    'citation',
    'citations',
    'quote',
    'quotes',
    'quoted',
    'quoting',
    'reference',
    'references',
    'referenced',
    'referencing'
  ],
  ingest: [
    'ingest',
    'ingests',
    'ingested',
    'ingesting',
    'ingestion',
    'import',
    'imports',
    'imported',
    'importing',
    'load',
    'loads',
    'loaded',
    'loading',
    'loader',
    'loaders'
  ],
  answer: [
    'answer',
    'answers',
    'answered',
    'answering',
    'respond',
    'responds',
    'responded',
    'responding',
    'response',
    'responses',
    'reply',
    'replies',
    'replied'
  ],
  refuse: [
    'refuse',
    'refuses',
    'refused',
    'refusing',
    'refusal',
    'decline',
    'declines',
    'declined',
    'declining',
    'abstain',
    'abstains',
    'abstained',
    'abstention'
  ],
  evaluate: [
    'report',
    'reports',
    'reported',
    'reporting',
    'evaluate',
    'evaluates',
    'evaluated',
    'evaluating',
    'evaluation',
    'evaluations',
    'compute',
    'computes',
    'computed',
    'computing',
    'calculation',
    'calculate',
    'calculates',
    'calculated',
    'calculating',
    'assess',
    'assesses',
    'assessed',
    'assessing',
    'assessment',
    'measure',
    'measures',
    'measured',
    'measuring',
    'measurement',
    'measurements',
    'metric',
    'metrics'
  ],
  summarize: [
    'summarize',
    'summarizes',
    'summarized',
    'summarizing',
    'summarise',
    'summarises',
    'summarised',
    'summary',
    'summaries'
  ],
  classify: [
    'classify',
    'classifies',
    'classified',
    'classifying',
    'classification',
    'categorize',
    'categorizes',
    'categorized',
    'categorise',
    'categorises',
    'categorised'
  ],
  extract: [
    'extract',
    'extracts',
    'extracted',
    'extracting',
    'extraction',
    'extractions'
  ],
  create: ['create', 'creates', 'created', 'creating', 'creation', 'add', 'adds', 'added', 'adding'],
  update: [
    'update',
    'updates',
    'updated',
    'updating',
    'edit',
    'edits',
    'edited',
    'editing',
    'modify',
    'modifies',
    'modified',
    'modifying'
  ],
  delete: [
    'delete',
    'deletes',
    'deleted',
    'deleting',
    'deletion',
    'remove',
    'removes',
    'removed',
    'removing'
  ],
  view: [
    'view',
    'views',
    'viewed',
    'viewing',
    'list',
    'lists',
    'listed',
    'listing',
    'display',
    'displays',
    'displayed',
    'displaying',
    'show',
    'shows',
    'shown',
    'showing'
  ],
  upload: ['upload', 'uploads', 'uploaded', 'uploading'],
  download: ['download', 'downloads', 'downloaded', 'downloading'],
  validate: [
    'validate',
    'validates',
    'validated',
    'validating',
    'validation',
    'verify',
    'verifies',
    'verified',
    'verifying',
    'verification',
    'check',
    'checks',
    'checked',
    'checking'
  ],
  generate: [
    'generate',
    'generates',
    'generated',
    'generating',
    'generation',
    'produce',
    'produces',
    'produced',
    'producing',
    'output',
    'outputs',
    'return',
    'returns',
    'returned',
    'returning',
    'print',
    'prints',
    'printed',
    'printing'
  ],
  rank: [
    'rank',
    'ranks',
    'ranked',
    'ranking',
    'rerank',
    'reranks',
    'reranked',
    'reranking',
    'reranker',
    'sort',
    'sorts',
    'sorted',
    'sorting'
  ],
  authorize: [
    'authorize',
    'authorizes',
    'authorized',
    'authorization',
    'permission',
    'permissions',
    'rbac',
    'acl'
  ],
  heldout: ['heldout', 'holdout', 'held-out', 'hold-out']
}

const SYNONYMS = new Map<string, string>()
for (const [canonical, words] of Object.entries(WORD_GROUPS)) {
  for (const word of words) SYNONYMS.set(word, canonical)
}

const STOPWORDS = new Set([
  'a',
  'an',
  'the',
  'and',
  'or',
  'but',
  'nor',
  'so',
  'yet',
  'for',
  'of',
  'to',
  'in',
  'on',
  'at',
  'by',
  'with',
  'from',
  'as',
  'into',
  'onto',
  'over',
  'under',
  'about',
  'after',
  'before',
  'during',
  'between',
  'through',
  'via',
  'per',
  'than',
  'then',
  'that',
  'this',
  'these',
  'those',
  'it',
  'its',
  'they',
  'them',
  'their',
  'there',
  'here',
  'we',
  'you',
  'your',
  'our',
  'i',
  'me',
  'my',
  'he',
  'she',
  'his',
  'her',
  'who',
  'whom',
  'which',
  'what',
  'when',
  'where',
  'why',
  'how',
  'all',
  'any',
  'each',
  'every',
  'some',
  'few',
  'more',
  'most',
  'other',
  'others',
  'such',
  'no',
  'not',
  'none',
  'only',
  'also',
  'just',
  'very',
  'can',
  'could',
  'may',
  'might',
  'will',
  'would',
  'shall',
  'should',
  'must',
  'need',
  'needs',
  'needed',
  'needing',
  'have',
  'has',
  'had',
  'having',
  'be',
  'is',
  'are',
  'was',
  'were',
  'been',
  'being',
  'do',
  'does',
  'did',
  'doing',
  'done',
  'use',
  'uses',
  'used',
  'using',
  'build',
  'builds',
  'built',
  'building',
  'implement',
  'implements',
  'implemented',
  'implementing',
  'develop',
  'develops',
  'developed',
  'developing',
  'design',
  'designs',
  'designed',
  'designing',
  'system',
  'systems',
  'application',
  'applications',
  'app',
  'apps',
  'project',
  'projects',
  'solution',
  'solutions',
  'software',
  'tool',
  'tools',
  'utility',
  'program',
  'programs',
  'code',
  'codebase',
  'part',
  'parts',
  'feature',
  'features',
  'support',
  'supports',
  'supported',
  'supporting',
  'provide',
  'provides',
  'provided',
  'providing',
  'allow',
  'allows',
  'allowed',
  'allowing',
  'enable',
  'enables',
  'enabled',
  'enabling',
  'ensure',
  'ensures',
  'ensured',
  'ensuring',
  'include',
  'includes',
  'included',
  'including',
  'based',
  'make',
  'makes',
  'making',
  'made',
  'able',
  'way',
  'ways',
  'one',
  'two',
  'three',
  'first',
  'second',
  'third',
  'given',
  'supplied',
  'provided',
  'within',
  'across',
  'without',
  'require',
  'requires',
  'required',
  'requiring',
  'expected',
  'expect',
  'expects'
])

interface RawBriefItem extends LineRange {
  text: string
  source: string
  section: string
  bullet: boolean
  order: number
  root: boolean
}

interface ScoredCandidate {
  text: string
  source: string
  section: string
  order: number
  key: boolean
  behavior: boolean
  inBehaviorSection: boolean
  keyRank: number
  behaviorRank: number
  signature: string
}

interface DesignChunk extends LineRange {
  section: string
  text: string
  tokens: Set<string>
}

function cleanInline(raw: string): string {
  return String(raw ?? '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=$|[\s).,;:!?])/g, '$1$2')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function capText(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.slice(0, max - 1)
  const atSpace = cut.lastIndexOf(' ')
  return `${(atSpace > max * 0.6 ? cut.slice(0, atSpace) : cut).trimEnd()}…`
}

function splitSentences(text: string): string[] {
  return String(text ?? '')
    .split(/(?<=[.!?])\s+(?=[A-Z0-9`"'(\[])/)
    .map((part) => part.trim())
    .filter(Boolean)
}

function isMeaningfulText(text: string): boolean {
  if (text.length < 4) return false
  if (/^<[^>]*>$/.test(text) || /^\{\{.*\}\}$/.test(text)) return false
  if (/^[.\-–—_:;,\s]+$/.test(text)) return false
  if (/:$/.test(text) && text.length <= 90) return false
  if (/^(?:todo|tbd|n\/a|none)$/i.test(text)) return false
  if (/^(?:https?:\/\/\S+|www\.\S+)$/i.test(text)) return false
  return true
}

function headingInfo(stack: Array<{ level: number; text: string }>): {
  label: string
  root: boolean
} {
  if (!stack.length) return { label: '', root: true }
  const hasDeepSection = stack.some((heading) => heading.level >= 2)
  const label = hasDeepSection
    ? stack
        .filter((heading) => heading.level >= 2)
        .map((heading) => heading.text)
        .join(' / ')
    : stack[stack.length - 1].text
  return { label, root: !hasDeepSection }
}

function parseSourceItems(rawText: string, sourceName: string, startOrder: number): RawBriefItem[] {
  const lines = String(rawText ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
  const items: RawBriefItem[] = []
  let stack: Array<{ level: number; text: string }> = []
  let pending: RawBriefItem | null = null
  let inFence = false
  let inFrontmatter = false
  let order = startOrder

  const flush = (): void => {
    if (!pending) return
    const text = capText(cleanInline(pending.text), 1_500)
    if (isMeaningfulText(text)) items.push({ ...pending, text })
    pending = null
  }

  const addItem = (text: string, bullet: boolean, line: number): void => {
    const { label, root } = headingInfo(stack)
    pending = {
      fromLine: line,
      toLine: line,
      text,
      source: sourceName,
      section: label,
      bullet,
      order: order++,
      root
    }
  }

  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index]
    const line = rawLine.trim()
    if (index === 0 && line === '---') {
      inFrontmatter = true
      continue
    }
    if (inFrontmatter) {
      if (line === '---' || line === '...') inFrontmatter = false
      continue
    }
    if (/^```/.test(line)) {
      flush()
      inFence = !inFence
      continue
    }
    if (inFence) continue
    if (!line) {
      flush()
      continue
    }
    const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
    if (heading) {
      flush()
      const level = heading[1].length
      const title = cleanInline(heading[2])
      stack = stack.filter((entry) => entry.level < level)
      stack.push({ level, text: title })
      continue
    }
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(line)) {
      flush()
      continue
    }
    if (/^\|.*\|$/.test(line)) {
      flush()
      const next = (lines[index + 1] ?? '').trim()
      const divider = /^\|?[\s:|-]+\|?$/.test(line) || /^\|?[\s:|-]+\|?$/.test(next)
      if (divider) continue
      const cells = line
        .split('|')
        .slice(1, -1)
        .map((cell) => cleanInline(cell))
        .filter(Boolean)
      if (!cells.length) continue
      const rowText = cells.join(' — ')
      if (isMeaningfulText(rowText)) {
        const { label, root } = headingInfo(stack)
        items.push({
          fromLine: index + 1,
          toLine: index + 1,
          text: capText(rowText, 1_500),
          source: sourceName,
          section: label,
          bullet: true,
          order: order++,
          root
        })
      }
      continue
    }
    const quoted = line.match(/^>\s?(.*)$/)
    if (quoted) {
      flush()
      if (quoted[1].trim()) addItem(quoted[1].trim(), false, index + 1)
      continue
    }
    const bullet = rawLine.match(/^(\s*)(?:[-*+•–]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/)
    if (bullet) {
      flush()
      const text = bullet[2].trim()
      if (text) addItem(text, true, index + 1)
      continue
    }
    const openPending = pending as RawBriefItem | null
    if (openPending) {
      openPending.text = `${openPending.text} ${line}`
      openPending.toLine = index + 1
      continue
    }
    addItem(line, false, index + 1)
  }
  flush()
  return items
}

function behaviorSignal(text: string): number {
  let score = 0
  if (BEHAVIOR_VERB.test(text)) score += 2
  if (OUTCOME_PATTERN.test(text)) score += 1
  if (MODAL.test(text)) score += 1
  return score
}

function candidatesFromItem(raw: RawBriefItem): ScoredCandidate[] {
  const sectionKey = KEY_SECTION.test(raw.section)
  const sectionBehavior = BEHAVIOR_SECTION.test(raw.section)
  const sectionSkip = SKIP_SECTION.test(raw.section)
  const sectionData = DATA_SECTION.test(raw.section)
  const pieces =
    raw.bullet && raw.text.length <= MAX_ITEM_CHARS + 20
      ? [raw.text]
      : splitSentences(raw.text)
  const out: ScoredCandidate[] = []
  pieces.forEach((piece, pieceIndex) => {
    const text = capText(cleanInline(piece), MAX_ITEM_CHARS)
    if (!isMeaningfulText(text)) return
    const modal = MODAL.test(text)
    const imperative = IMPERATIVE_START.test(text)
    const signal = behaviorSignal(text)
    const concrete = CONCRETE.test(text)
    const requirementLike = modal || imperative || signal >= 2

    let key = false
    if (raw.bullet) {
      key =
        requirementLike ||
        concrete ||
        (sectionKey && !sectionSkip) ||
        (raw.root && text.length >= 18)
    } else if (raw.root) {
      key =
        requirementLike ||
        /\b(?:build|create|develop|design|implement|deliver|goal|objective|aim|purpose)\b/i.test(text) ||
        (concrete && text.length >= 25)
    } else if (sectionKey && !sectionSkip) {
      key =
        requirementLike ||
        (concrete && text.length >= 20) ||
        (sectionBehavior && text.length >= 20)
    } else {
      key =
        requirementLike ||
        (concrete && text.length >= 20 && (sectionData || !sectionSkip))
    }

    let behavior = false
    if (sectionBehavior) {
      behavior = raw.bullet || modal || signal >= 1 || text.length >= 20
    } else {
      behavior =
        signal >= 2 &&
        (sectionKey || raw.root || signal >= 3 || (raw.bullet && !sectionSkip))
    }

    if (!key && !behavior) return

    const keyRank =
      (raw.bullet ? 2 : 0) +
      (sectionKey ? 2 : 0) +
      (modal ? 1 : 0) +
      (imperative ? 1 : 0) +
      (signal >= 2 ? 1 : 0) +
      (concrete ? 1 : 0) -
      (sectionSkip ? 1 : 0)
    const behaviorRank =
      (sectionBehavior ? 2 : 0) + signal + (modal ? 1 : 0) + (raw.bullet ? 1 : 0)

    out.push({
      text,
      source: raw.source,
      section: raw.section,
      order: raw.order + pieceIndex / 20,
      key,
      behavior,
      inBehaviorSection: sectionBehavior,
      keyRank,
      behaviorRank,
      signature: rawSignature(text)
    })
  })
  return out
}

function rawSignature(text: string): string {
  const tokens = [...tokenSetFromText(text)].sort()
  return tokens.length ? tokens.join(' ') : text.toLowerCase().replace(/\s+/g, ' ').trim()
}

function uniqueCandidates(list: ScoredCandidate[]): ScoredCandidate[] {
  const seen = new Set<string>()
  const out: ScoredCandidate[] = []
  for (const candidate of list) {
    const key = candidate.signature
    if (seen.has(key)) continue
    seen.add(key)
    out.push(candidate)
  }
  return out
}

function pickCandidates(
  list: ScoredCandidate[],
  field: 'key' | 'behavior',
  cap: number
): ScoredCandidate[] {
  const chosen = list.filter((candidate) => candidate[field])
  const ranked = [...chosen].sort((a, b) => {
    const rankA = field === 'key' ? a.keyRank : a.behaviorRank
    const rankB = field === 'key' ? b.keyRank : b.behaviorRank
    if (rankB !== rankA) return rankB - rankA
    return a.order - b.order
  })
  return ranked.slice(0, cap).sort((a, b) => a.order - b.order)
}

function isBriefFileName(name: string): boolean {
  const leaf = String(name ?? '').replace(/\\/g, '/').split('/').pop() ?? ''
  return BRIEF_FILE.test(leaf)
}

function promptIsFileCheckOnly(prompt: string): boolean {
  const text = prompt.trim()
  if (!text || text.length > 180) return false
  const withoutRefs = text.replace(
    /[`"'()]*[\w./\\-]+\.(?:md|markdown|txt|pdf|docx?|jsonl?|csv|tsv|ya?ml|html?|eml|vtt|srt|log)[`"'()]*/gi,
    ' '
  )
  if (/\b(?:build|create|implement|develop|design|make|add|support|fix|update)\b/i.test(withoutRefs)) {
    return false
  }
  const words = withoutRefs
    .replace(/[^a-z0-9]+/gi, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  return (
    /\b(?:check|read|open|look\s+at|review|use|follow|analy[sz]e|inspect)\b/i.test(withoutRefs) &&
    words.length <= 6
  )
}

function extractFromSources(
  sourceList: Array<{ name: string; text: string }>
): { key: ScoredCandidate[]; behaviors: ScoredCandidate[] } {
  let all: ScoredCandidate[] = []
  let startOrder = 0
  for (const source of sourceList) {
    const rawItems = parseSourceItems(source.text, source.name, startOrder)
    startOrder += rawItems.length + 1
    for (const raw of rawItems) all.push(...candidatesFromItem(raw))
  }
  all = uniqueCandidates(all)
  if (!all.length) return { key: [], behaviors: [] }
  const behaviorCandidates = all.filter((candidate) => candidate.behavior)
  const explicitBehaviors = behaviorCandidates.filter((candidate) => candidate.inBehaviorSection)
  const keyPool = explicitBehaviors.length
    ? all.filter((candidate) => candidate.key && !candidate.inBehaviorSection)
    : all
  const key = pickCandidates(keyPool.length ? keyPool : all, 'key', MAX_KEY_REQUIREMENTS)
  let behaviors = pickCandidates(
    explicitBehaviors.length ? explicitBehaviors : behaviorCandidates,
    'behavior',
    MAX_REQUIRED_BEHAVIORS
  )
  if (!behaviors.length) {
    const fallback = all.filter((candidate) => behaviorSignal(candidate.text) >= 1)
    behaviors = (fallback.length ? fallback : key).slice(0, 6)
  }
  return { key, behaviors }
}

function extractBrief(
  prompt: string,
  sources: ReadonlyArray<DesignSource>
): { names: string[]; key: ScoredCandidate[]; behaviors: ScoredCandidate[] } {
  const usable = sources
    .filter((source) => source.text.trim().length > 0)
    .map((source) => ({ name: source.name || 'Source', text: source.text }))
  const briefFiles = usable.filter((source) => isBriefFileName(source.name))
  const attempts: Array<{ name: string; text: string }>[] = []
  if (briefFiles.length) attempts.push(briefFiles)
  if (usable.length && usable.length !== briefFiles.length) attempts.push(usable)
  const promptText = String(prompt ?? '').trim()
  if (promptText && !promptIsFileCheckOnly(promptText)) {
    attempts.push([{ name: 'Plan prompt', text: promptText }])
  }
  for (const attempt of attempts) {
    const extracted = extractFromSources(attempt)
    if (extracted.key.length || extracted.behaviors.length) {
      return {
        names: attempt.map((source) => source.name),
        key: extracted.key,
        behaviors: extracted.behaviors
      }
    }
  }
  return { names: [], key: [], behaviors: [] }
}

function stemToken(token: string): string {
  if (token.length <= 3) return token
  if (token.endsWith('ies')) return `${token.slice(0, -3)}y`
  if (token.endsWith('ing') && token.length > 5) return token.slice(0, -3)
  if (token.endsWith('ed') && token.length > 4) return token.slice(0, -2)
  if (token.endsWith('es') && /(?:ch|sh|ss|x|z)es$/.test(token)) return token.slice(0, -2)
  if (token.endsWith('s') && !token.endsWith('ss') && token.length > 4) {
    return token.slice(0, -1)
  }
  return token
}

function canonicalWord(raw: string): string | null {
  const token = raw.toLowerCase().replace(/[’']/g, '')
  if (!token) return null
  const mapped = SYNONYMS.get(token)
  if (mapped) return mapped
  const stemmed = stemToken(token)
  const mappedStem = SYNONYMS.get(stemmed)
  if (mappedStem) return mappedStem
  if (STOPWORDS.has(token) || STOPWORDS.has(stemmed)) return null
  if (/^\d+$/.test(stemmed) && stemmed.length <= 2) return null
  return stemmed
}

function tokenSetFromText(text: string): Set<string> {
  const tokens = new Set<string>()
  const lower = String(text ?? '').toLowerCase()
  const addWord = (raw: string): void => {
    const canonical = canonicalWord(raw)
    if (canonical) tokens.add(canonical)
  }
  const addPath = (raw: string): void => {
    const path = raw.replace(/\\/g, '/')
    tokens.add(`path:${path}`)
    const leaf = path.split('/').pop() ?? path
    if (leaf.includes('.')) tokens.add(`file:${leaf}`)
    for (const part of path.split(/[\\/.]/)) addWord(part)
  }
  for (const match of lower.matchAll(/[a-z0-9]+(?:[._/\\-][a-z0-9]+)*/g)) {
    const raw = match[0]
    if (/[\\/]/.test(raw)) {
      addPath(raw)
      continue
    }
    if (/\.(?:jsonl|json|csv|tsv|pdf|docx?|md|txt|ya?ml|html?|eml|vtt|srt|log)$/.test(raw)) {
      tokens.add(`file:${raw}`)
      for (const part of raw.split('.')) addWord(part)
      continue
    }
    if (SYNONYMS.has(raw)) {
      addWord(raw)
      continue
    }
    if (raw.includes('-') && !/\d/.test(raw)) {
      addWord(raw)
      for (const part of raw.split('-')) addWord(part)
      continue
    }
    addWord(raw)
  }
  if (REFUSAL_PATTERN.test(lower)) {
    tokens.add('refuse')
    tokens.add('answer')
  }
  if (HELDOUT_PATTERN.test(lower)) {
    tokens.add('heldout')
    tokens.add('set')
  }
  return tokens
}

function buildWeights(texts: string[]): Map<string, number> {
  const sets = texts.map((text) => tokenSetFromText(text))
  const df = new Map<string, number>()
  for (const set of sets) {
    for (const token of set) df.set(token, (df.get(token) ?? 0) + 1)
  }
  const total = Math.max(1, sets.length)
  const weights = new Map<string, number>()
  for (const [token, count] of df) {
    weights.set(token, 0.5 + Math.log((total + 1) / count))
  }
  return weights
}

function tokenWeight(token: string, weights: Map<string, number>): number {
  const base = weights.get(token) ?? 1
  const specific =
    token.startsWith('path:') ||
    token.startsWith('file:') ||
    /\d/.test(token) ||
    token.includes('.') ||
    token.includes('-')
  return specific ? base * 1.2 : base
}

function skippedHeadingKind(title: string): 'plan' | 'ask' | null {
  const normalized = title
    .replace(/^\d+(?:\.\d+)*[.)]?\s*/, '')
    .trim()
    .toLowerCase()
  if (/\bask interpretation\b/.test(normalized)) return 'ask'
  if (/^plan prompt\b/.test(normalized)) return 'plan'
  return null
}

function planSkipBoundary(title: string, level: number): boolean {
  const numbered = /^\d+(?:\.\d+)*[.)]?\s+/.test(title)
  if (level <= 2 && numberInTitle(title) > 1 && DESIGN_BOUNDARY.test(title)) return true
  if (level <= 2 && DESIGN_BOUNDARY.test(title)) return true
  return numbered && level === 2 && DESIGN_BOUNDARY.test(title)
}

function numberInTitle(title: string): number {
  const match = title.match(/^(\d+(?:\.\d+)*)[.)]?\s+/)
  return match ? Number.parseInt(match[1].split('.')[0], 10) : 0
}

function isMeaningfulDesignText(text: string): boolean {
  if (!isMeaningfulText(text)) return false
  if (/^summary\s*:/i.test(text)) return false
  return true
}

function parseDesignChunks(doc: string): DesignChunk[] {
  const lines = String(doc ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
  const chunks: DesignChunk[] = []
  let stack: Array<{ level: number; text: string }> = []
  let skipKind: 'plan' | 'ask' | null = null
  let skipLevel = 0
  let pending: (LineRange & { text: string; section: string }) | null = null
  let inFence = false

  const sectionLabel = (): string => {
    const deep = stack.filter((heading) => heading.level >= 2)
    if (deep.length) return deep[deep.length - 1].text
    return stack.length ? stack[stack.length - 1].text : ''
  }
  const flush = (): void => {
    if (!pending) return
    const text = capText(cleanInline(pending.text), 600)
    if (isMeaningfulDesignText(text)) {
      const tokens = tokenSetFromText(text)
      if (tokens.size) chunks.push({ ...pending, text, tokens })
    }
    pending = null
  }

  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index]
    const line = rawLine.trim()
    const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
    if (heading) {
      flush()
      const level = heading[1].length
      const title = cleanInline(heading[2])
      const kind = skippedHeadingKind(title)
      if (kind) {
        skipKind = kind
        skipLevel = level
        continue
      }
      if (skipKind === 'ask') {
        if (level <= skipLevel) skipKind = null
        else continue
      } else if (skipKind === 'plan') {
        if (level <= skipLevel && planSkipBoundary(title, level)) skipKind = null
        else continue
      }
      if (skipKind !== null) continue
      stack = stack.filter((entry) => entry.level < level)
      stack.push({ level, text: title })
      continue
    }
    if (skipKind !== null) {
      pending = null
      continue
    }
    if (/^```/.test(line)) {
      flush()
      inFence = !inFence
      continue
    }
    if (!line) {
      flush()
      continue
    }
    if (!inFence && /^>/.test(line)) {
      flush()
      continue
    }
    if (!inFence && /^(?:-{3,}|\*{3,}|_{3,})$/.test(line)) {
      flush()
      continue
    }
    if (!inFence && /^\|.*\|$/.test(line)) {
      flush()
      const next = (lines[index + 1] ?? '').trim()
      if (/^\|?[\s:|-]+\|?$/.test(line) || /^\|?[\s:|-]+\|?$/.test(next)) continue
      const cells = line
        .split('|')
        .slice(1, -1)
        .map((cell) => cleanInline(cell))
        .filter(Boolean)
      if (cells.length) pending = { text: cells.join(' — '), section: sectionLabel(), fromLine: index + 1, toLine: index + 1 }
      continue
    }
    if (!inFence) {
      const bullet = rawLine.match(/^(\s*)(?:[-*+•–]|\d+[.)])\s+(.*)$/)
      if (bullet) {
        flush()
        pending = { text: bullet[2].trim(), section: sectionLabel(), fromLine: index + 1, toLine: index + 1 }
        continue
      }
    }
    if (pending) {
      pending.text = `${pending.text} ${line}`
      pending.toLine = index + 1
      continue
    }
    pending = { text: line, section: sectionLabel(), fromLine: index + 1, toLine: index + 1 }
  }
  flush()
  return chunks
}

function coverageThreshold(tokenCount: number): { minMatches: number; minRatio: number } {
  if (tokenCount <= 2) return { minMatches: tokenCount, minRatio: 0.999 }
  if (tokenCount <= 4) return { minMatches: Math.min(tokenCount, 3), minRatio: 0.68 }
  if (tokenCount === 5) return { minMatches: 3, minRatio: 0.55 }
  return { minMatches: Math.max(3, Math.ceil(tokenCount * 0.5)), minRatio: 0.5 }
}

function evidenceLabel(chunk: DesignChunk): string {
  const text = capText(chunk.text, MAX_EVIDENCE_CHARS)
  return chunk.section ? `${chunk.section}: ${text}` : text
}

function matchItem(
  text: string,
  chunks: ReadonlyArray<DesignChunk>,
  weights: Map<string, number>
): DesignChunk | null {
  const tokens = tokenSetFromText(text)
  if (!tokens.size || !chunks.length) return null
  const entries = [...tokens].map((token) => ({
    token,
    weight: tokenWeight(token, weights)
  }))
  const totalWeight = entries.reduce((sum, entry) => sum + entry.weight, 0)
  if (totalWeight <= 0) return null
  const { minMatches, minRatio } = coverageThreshold(tokens.size)
  let best: { ratio: number; matched: number; length: number; chunk: DesignChunk } | null = null
  for (const chunk of chunks) {
    let matched = 0
    let matchedWeight = 0
    for (const entry of entries) {
      if (chunk.tokens.has(entry.token)) {
        matched += 1
        matchedWeight += entry.weight
      }
    }
    if (matched < minMatches) continue
    const ratio = matchedWeight / totalWeight
    if (ratio < minRatio) continue
    if (
      !best ||
      ratio > best.ratio + 0.0001 ||
      (Math.abs(ratio - best.ratio) <= 0.0001 && matched > best.matched) ||
      (Math.abs(ratio - best.ratio) <= 0.0001 &&
        matched === best.matched &&
        chunk.text.length < best.length)
    ) {
      best = {
        ratio,
        matched,
        length: chunk.text.length,
        chunk
      }
    }
  }
  return best?.chunk ?? null
}

export function buildTaskPoints(brief: string, doc: string): TaskPoint[] {
  const points = parseSourceItems(brief, '', 0).flatMap((raw) => {
    if (/\binterview (?:format|schedule)\b/i.test(raw.section)) return []
    const behavior = BEHAVIOR_SECTION.test(raw.section)
    const pieces = raw.bullet ? [raw.text] : splitSentences(raw.text)
    return pieces.filter((text) => {
      if (!isMeaningfulText(text) || /\b(?:interviewer|not required)\b|^no .+ (?:is|are) required/i.test(text)) return false
      return behavior || MODAL.test(text) || IMPERATIVE_START.test(text) ||
        (raw.bullet && !SKIP_SECTION.test(raw.section)) || /^(?:choose|make|demonstrate|prioritize)\b|\b(?:do not|outside scope|out of scope)\b/i.test(text)
    }).map((text) => ({ text, fromLine: raw.fromLine, toLine: raw.toLine, behavior }))
  })
  const chunks = parseDesignChunks(doc)
  if (points.length * chunks.length > 1_000_000) throw new Error('Review a smaller section of the brief at a time.')
  const weights = buildWeights(points.map((point) => point.text))
  return points.map((point) => {
    const match = matchItem(point.text, chunks, weights)
    return { ...point, design: match && { fromLine: match.fromLine, toLine: match.toLine } }
  })
}

function toItems(
  candidates: ReadonlyArray<ScoredCandidate>,
  chunks: ReadonlyArray<DesignChunk>,
  weights: Map<string, number>
): DesignAskItem[] {
  return candidates.map((candidate) => {
    const evidence = matchItem(candidate.text, chunks, weights)
    return {
      text: candidate.text,
      source: candidate.source,
      covered: evidence !== null,
      evidence: evidence ? evidenceLabel(evidence) : ''
    }
  })
}

export function buildDesignAskCoverage(
  doc: string,
  prompt = '',
  sources: ReadonlyArray<DesignSource> = []
): DesignAskCoverage {
  const brief = extractBrief(prompt, sources)
  if (!brief.key.length && !brief.behaviors.length) {
    return { sources: [], keyRequirements: [], requiredBehaviors: [] }
  }
  const chunks = parseDesignChunks(doc)
  const uniqueTexts = [...new Set([...brief.key, ...brief.behaviors].map((item) => item.text))]
  const weights = buildWeights(uniqueTexts)
  return {
    sources: brief.names,
    keyRequirements: toItems(brief.key, chunks, weights),
    requiredBehaviors: toItems(brief.behaviors, chunks, weights)
  }
}
