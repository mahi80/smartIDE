import { app } from 'electron'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { EvalProgress, EvalQuestion, EvalQuestionResult, EvalReport } from '../shared/types'
import {
  buildGoldenQuestions,
  emptyGrade,
  formatEvalReport,
  gradeAnswer,
  summarizeEval,
  type EvalAnswerTiming,
  type EvalEvidence
} from './interviewEvalCore'

export interface InterviewEvalRequest {
  evidence: EvalEvidence
  provider: string
  model: string
  maxQuestions?: number
  reportDir?: string
  generate: (
    questions: EvalQuestion[],
    onProgress: (progress: EvalProgress) => void
  ) => Promise<EvalAnswerTiming[]>
  onProgress?: (progress: EvalProgress) => void
}

export async function runInterviewEval(request: InterviewEvalRequest): Promise<EvalReport> {
  const questions = buildGoldenQuestions(request.evidence, {
    maxQuestions: request.maxQuestions
  })
  if (!questions.length) {
    throw new Error('Nothing to evaluate yet: add a saved design document or interview prep notes first.')
  }
  const raw = await request.generate(questions, (progress) => request.onProgress?.(progress))
  const results: EvalQuestionResult[] = []
  for (let index = 0; index < raw.length && index < questions.length; index++) {
    const question = questions[index]
    const timing = raw[index]
    const failed = Boolean(timing.error) && !timing.answer.trim()
    const grade = failed ? emptyGrade('error') : gradeAnswer(question, timing.answer, request.evidence)
    const result: EvalQuestionResult = {
      question,
      answer: timing.answer,
      firstTokenMs: timing.firstTokenMs,
      totalMs: timing.totalMs,
      grade
    }
    if (timing.error) result.error = timing.error
    results.push(result)
  }

  const report: EvalReport = {
    createdAt: new Date().toISOString(),
    provider: request.provider,
    model: request.model,
    summary: summarizeEval(results),
    results
  }
  const dir = request.reportDir ?? join(app.getPath('userData'), 'evals')
  await mkdir(dir, { recursive: true })
  const stamp = report.createdAt.replace(/[:.]/g, '-')
  const base = join(dir, `interview-eval-${stamp}`)
  await writeFile(`${base}.json`, JSON.stringify(report, null, 2), 'utf8')
  const markdownPath = `${base}.md`
  await writeFile(markdownPath, formatEvalReport(report), 'utf8')
  return { ...report, reportPath: markdownPath }
}
