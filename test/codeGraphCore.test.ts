import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  assembleCodeGraph,
  blastRadius,
  codeLanguageOf,
  extractRawImports,
  extractSymbols,
  normalizePosixPath,
  simulateCodeGraphImpact
} from '../src/shared/codeGraphCore.ts'
import type {
  AcceptanceRow,
  AcceptanceStatus,
  CodeLanguage,
  RequirementKind
} from '../src/shared/types.ts'

function file(path: string, language: CodeLanguage, content: string) {
  return { path, language, content, loc: content.split('\n').length }
}

function requirement(
  id: string,
  kind: RequirementKind,
  text: string,
  status: AcceptanceStatus,
  files: string[] = [],
  stepLabel = 'step-1'
): AcceptanceRow {
  return {
    requirementId: id,
    kind,
    text,
    section: 'Requirements',
    sectionTitle: 'Requirements',
    status,
    steps: files.length
      ? [
          {
            planId: 'p1',
            planTitle: 'Plan',
            stepId: '1',
            stepLabel,
            stepTitle: stepLabel,
            stepStatus: 'done',
            runId: 'r1',
            verifyId: null,
            runStatus: 'done',
            gateStatus: null,
            checks: [],
            files,
            verificationStatus: null,
            verificationSummary: null,
            screenshots: []
          }
        ]
      : [],
    citation: id
  }
}

function sampleGraph() {
  const files = [
    file(
      'src/api/server.ts',
      'typescript',
      "import { createRoutes } from './routes'\nexport function startServer(): void {}\n"
    ),
    file(
      'src/api/routes.ts',
      'typescript',
      "import { answerQuery } from '../rag/answer'\nimport type { User } from '../shared/types'\nexport function createRoutes() {}\n"
    ),
    file(
      'src/rag/answer.ts',
      'typescript',
      "import type { User } from '../shared/types'\nexport function answerQuery(input: string) {}\nexport function cachingLayer() {}\n"
    ),
    file('src/shared/types.ts', 'typescript', 'export interface User { id: string }\n')
  ]
  return files
}

test('language detection, path normalization and TS/JS import extraction', () => {
  assert.equal(normalizePosixPath('.\\src\\api\\..\\shared\\types.ts'), 'src/shared/types.ts')
  assert.equal(codeLanguageOf('src/app.tsx'), 'typescript')
  assert.equal(codeLanguageOf('src/app.mjs'), 'javascript')
  assert.equal(codeLanguageOf('src/types.d.ts'), null)
  assert.equal(codeLanguageOf('app/main.py'), 'python')
  assert.equal(codeLanguageOf('com/acme/App.java'), 'java')
  assert.equal(codeLanguageOf('README.md'), null)

  const imports = extractRawImports(
    'typescript',
    `import { a } from './a'
import type { B } from "../b"
import './side-effect.css'
// import x from './commented'
const local = require('./legacy')
const lazy = import('./lazy')
export { c } from './c'
`
  )
  assert.deepEqual(
    imports.map((item) => item.specifier).sort(),
    ['./a', './c', './lazy', './legacy', './side-effect.css', '../b'].sort()
  )
  assert.deepEqual(extractSymbols('typescript', 'export async function run() {}\nclass Box {}\nconst value = 1\n'), [
    'run',
    'Box',
    'value'
  ])
})

test('Python and Java import extraction', () => {
  const python = extractRawImports(
    'python',
    `from .service import run, build as make
import os, pkg.tools as tools
from ..shared import config
`
  )
  assert.deepEqual(python, [
    { specifier: '.service', names: ['run', 'build'] },
    { specifier: 'os' },
    { specifier: 'pkg.tools' },
    { specifier: '..shared', names: ['config'] }
  ])
  assert.deepEqual(extractSymbols('python', 'def main():\n  pass\nclass Worker:\n  pass\n'), ['main', 'Worker'])

  const java = extractRawImports(
    'java',
    `package com.acme;
import com.acme.util.Helper;
import static com.acme.util.Strings.join;
import com.acme.*;
`
  )
  assert.deepEqual(
    java.map((item) => item.specifier),
    ['com.acme.util.Helper', 'com.acme.util.Strings.join']
  )
  assert.deepEqual(
    extractSymbols('java', 'public class App {\n}\ninterface Repo {}\nrecord Item() {}\n'),
    ['App', 'Repo', 'Item']
  )
})

test('assembleCodeGraph resolves TS, Python and Java imports into edges', () => {
  const model = assembleCodeGraph({
    files: [
      ...sampleGraph(),
      file('app/main.py', 'python', 'from .service import run\n'),
      file('app/service.py', 'python', 'def run():\n  return 1\n'),
      file(
        'src/main/java/com/acme/App.java',
        'java',
        'import com.acme.util.Helper;\npublic class App {}\n'
      ),
      file('src/main/java/com/acme/util/Helper.java', 'java', 'public final class Helper {}\n')
    ],
    requirements: [],
    planSteps: [],
    changedFiles: []
  })
  assert.equal(model.stats.files, 8)
  assert.equal(model.stats.edges, 6)
  const pairs = model.edges.map((edge) => `${edge.from}->${edge.to}`).sort()
  assert.deepEqual(pairs, [
    'app/main.py->app/service.py',
    'src/api/routes.ts->src/rag/answer.ts',
    'src/api/routes.ts->src/shared/types.ts',
    'src/api/server.ts->src/api/routes.ts',
    'src/main/java/com/acme/App.java->src/main/java/com/acme/util/Helper.java',
    'src/rag/answer.ts->src/shared/types.ts'
  ])
  const answer = model.nodes.find((node) => node.id === 'src/rag/answer.ts')!
  assert.deepEqual(answer.importedBy, ['src/api/routes.ts'])
  assert.deepEqual(answer.imports, ['src/shared/types.ts'])
  assert.deepEqual(answer.symbols, ['answerQuery', 'cachingLayer'])
})

test('assembleCodeGraph maps requirements by run files, owns, inference and status severity', () => {
  const files = sampleGraph()
  const model = assembleCodeGraph({
    files,
    requirements: [
      requirement('FR-1', 'functional', 'List users from API routes', 'verified', ['src\\api\\routes.ts']),
      requirement('FR-2', 'functional', 'Answer questions from the RAG store', 'pending'),
      requirement('NFR-1', 'non-functional', 'Caching layer improves answer latency', 'in_progress'),
      requirement('EVAL-1', 'evaluation', 'Unrelated zzz qqq metric', 'uncovered')
    ],
    planSteps: [
      {
        id: '2',
        label: '#2 API routes',
        requirements: ['FR-2'],
        owns: ['src/rag/**'],
        status: 'running'
      }
    ],
    changedFiles: ['src/rag/answer.ts']
  })

  const byId = new Map(model.requirements.map((req) => [req.id, req]))
  assert.equal(byId.get('FR-1')?.matchedBy, 'run')
  assert.deepEqual(byId.get('FR-1')?.files, ['src/api/routes.ts'])
  assert.equal(byId.get('FR-2')?.matchedBy, 'owns')
  assert.deepEqual(byId.get('FR-2')?.files, ['src/rag/answer.ts'])
  assert.deepEqual(byId.get('FR-2')?.steps, ['#2 API routes'])
  assert.equal(byId.get('NFR-1')?.matchedBy, 'inferred')
  assert.deepEqual(byId.get('NFR-1')?.files, ['src/rag/answer.ts'])
  assert.equal(byId.get('EVAL-1')?.matchedBy, 'none')
  assert.deepEqual(byId.get('EVAL-1')?.files, [])
  assert.equal(model.stats.mappedRequirements, 3)

  const routes = model.nodes.find((node) => node.id === 'src/api/routes.ts')!
  assert.deepEqual(routes.requirements, ['FR-1'])
  assert.equal(routes.status, 'verified')

  const answer = model.nodes.find((node) => node.id === 'src/rag/answer.ts')!
  assert.deepEqual(answer.requirements, ['FR-2', 'NFR-1'])
  assert.equal(answer.status, 'pending')
  assert.equal(answer.changed, true)
  assert.deepEqual(answer.steps, ['#2 API routes'])

  const types = model.nodes.find((node) => node.id === 'src/shared/types.ts')!
  assert.deepEqual(types.requirements, [])
  assert.equal(types.status, 'none')
  assert.equal(types.changed, false)
})

test('assembleCodeGraph truncates nodes and records a note', () => {
  const model = assembleCodeGraph({
    files: sampleGraph(),
    requirements: [],
    planSteps: [],
    changedFiles: [],
    maxNodes: 2
  })
  assert.equal(model.nodes.length, 2)
  assert.equal(model.truncated, true)
  assert.equal(model.notes.length, 1)
  assert.match(model.notes[0], /Graph shows 2 of 4 source files/)
})

test('blastRadius walks direct and transitive dependents and collects pending requirements', () => {
  const model = assembleCodeGraph({
    files: sampleGraph(),
    requirements: [
      requirement('FR-1', 'functional', 'Routes', 'verified', ['src/api/routes.ts']),
      requirement('FR-2', 'functional', 'Answer', 'pending', ['src/rag/answer.ts']),
      requirement('EVAL-1', 'evaluation', 'Uncovered', 'uncovered')
    ],
    planSteps: [],
    changedFiles: []
  })

  const radius = blastRadius(model, 'src/shared/types.ts')
  assert.deepEqual(radius.direct, ['src/api/routes.ts', 'src/rag/answer.ts'])
  assert.deepEqual(radius.transitive, [
    'src/api/routes.ts',
    'src/api/server.ts',
    'src/rag/answer.ts'
  ])
  assert.deepEqual(radius.requirements, ['FR-1', 'FR-2'])
  assert.deepEqual(radius.pendingRequirements, ['FR-2'])

  const answerRadius = blastRadius(model, 'src/rag/answer.ts')
  assert.deepEqual(answerRadius.direct, ['src/api/routes.ts'])
  assert.deepEqual(answerRadius.transitive, ['src/api/routes.ts', 'src/api/server.ts'])

  const leaf = blastRadius(model, 'src/api/server.ts')
  assert.deepEqual(leaf.direct, [])
  assert.deepEqual(leaf.transitive, [])
  assert.deepEqual(leaf.pendingRequirements, [])

  const missing = blastRadius(model, 'does/not/exist.ts')
  assert.deepEqual(missing, {
    nodeId: 'does/not/exist.ts',
    direct: [],
    transitive: [],
    requirements: [],
    pendingRequirements: []
  })
})

test('analyzes TypeScript classes, OOP links, routes and what-if impact', () => {
  const model = assembleCodeGraph({
    files: [
      file(
        'src/server.ts',
        'typescript',
        `import { listUsers } from './controllers/UsersController'
const app = express()
app.get('/api/users', listUsers)
app.listen(3000)
`
      ),
      file(
        'src/controllers/UsersController.ts',
        'typescript',
        `import type { Repository } from '../repositories/Repository'
import { UserRepository } from '../repositories/UserRepository'
export class UsersController {
  private repo: Repository
  constructor() { this.repo = new UserRepository() }
  listUsers() { return this.repo.findAll() }
}
export function listUsers() {
  const controller = new UsersController()
  return controller.listUsers()
}
`
      ),
      file(
        'src/repositories/Repository.ts',
        'typescript',
        'export interface Repository { findAll(): string[] }\n'
      ),
      file(
        'src/repositories/UserRepository.ts',
        'typescript',
        `import type { Repository } from './Repository'
export class UserRepository implements Repository {
  findAll() { return [] }
}
`
      )
    ],
    requirements: [
      requirement('FR-1', 'functional', 'List users endpoint', 'verified', [
        'src/controllers/UsersController.ts'
      ]),
      requirement('FR-2', 'functional', 'Repository persistence adapter', 'pending', [
        'src/repositories/UserRepository.ts'
      ])
    ],
    planSteps: [],
    changedFiles: []
  })

  assert.equal(model.stats.classes, 3)
  assert.equal(model.stats.methods, 5)
  assert.equal(model.stats.entryPoints, 1)

  const repo = model.classes.find((item) => item.id === 'src/repositories/Repository.ts#Repository')!
  assert.deepEqual(repo.usedBy, ['src/controllers/UsersController.ts#UsersController'])
  const userRepo = model.classes.find(
    (item) => item.id === 'src/repositories/UserRepository.ts#UserRepository'
  )!
  assert.deepEqual(userRepo.implements, ['src/repositories/Repository.ts#Repository'])
  const controller = model.classes.find(
    (item) => item.id === 'src/controllers/UsersController.ts#UsersController'
  )!
  assert.ok(controller.dependsOn.includes('src/repositories/Repository.ts#Repository'))
  assert.ok(controller.dependsOn.includes('src/repositories/UserRepository.ts#UserRepository'))

  const entry = model.entryPoints[0]
  assert.equal(entry.detail, 'GET /api/users')
  assert.equal(entry.methodId, 'src/controllers/UsersController.ts#listUsers')
  assert.ok(entry.reaches.includes('src/repositories/Repository.ts#Repository.findAll'))

  const findAll = model.methods.find(
    (item) => item.id === 'src/repositories/Repository.ts#Repository.findAll'
  )!
  assert.deepEqual(findAll.calledBy, ['src/controllers/UsersController.ts#UsersController.listUsers'])
  assert.deepEqual(findAll.reachedByEntryPoints, ['src/controllers/UsersController.ts#listUsers'])

  const methodImpact = simulateCodeGraphImpact(
    model,
    { kind: 'method', id: 'src/repositories/Repository.ts#Repository.findAll' },
    'modify'
  )
  assert.deepEqual(methodImpact.directCallers, [
    'src/controllers/UsersController.ts#UsersController.listUsers'
  ])
  assert.ok(methodImpact.transitiveCallers.includes('src/controllers/UsersController.ts#listUsers'))
  assert.deepEqual(methodImpact.entryPoints, ['src/controllers/UsersController.ts#listUsers'])
  assert.ok(methodImpact.impactedFiles.includes('src/controllers/UsersController.ts'))
  assert.ok(methodImpact.impactedClasses.includes('src/repositories/UserRepository.ts#UserRepository'))
  assert.deepEqual(methodImpact.requirements, ['FR-1', 'FR-2'])
  assert.deepEqual(methodImpact.pendingRequirements, ['FR-2'])
  assert.match(methodImpact.summary, /Modifying Repository\.findAll affects 3 files/)

  const classImpact = simulateCodeGraphImpact(
    model,
    { kind: 'class', id: 'src/repositories/Repository.ts#Repository' },
    'remove'
  )
  assert.ok(classImpact.impactedClasses.includes('src/repositories/Repository.ts#Repository'))
  assert.ok(classImpact.impactedClasses.includes('src/repositories/UserRepository.ts#UserRepository'))
  assert.deepEqual(classImpact.entryPoints, ['src/controllers/UsersController.ts#listUsers'])
  assert.match(classImpact.summary, /^Removing Repository affects/)

  const fileImpact = simulateCodeGraphImpact(
    model,
    { kind: 'file', id: 'src/repositories/UserRepository.ts' },
    'remove'
  )
  assert.ok(fileImpact.impactedFiles.includes('src/controllers/UsersController.ts'))
  assert.ok(fileImpact.impactedFiles.includes('src/server.ts'))

  const missing = simulateCodeGraphImpact(model, { kind: 'method', id: 'missing' }, 'modify')
  assert.deepEqual(missing.impactedFiles, [])
  assert.equal(missing.summary, 'Target missing was not found in the code graph.')
})

test('analyzes Python inheritance, decorated routes and call chains', () => {
  const model = assembleCodeGraph({
    files: [
      file(
        'app/service.py',
        'python',
        `class BaseService:
    def run(self):
        return self.execute()

class UserRepo:
    def fetch(self):
        return []

class UserService(BaseService):
    def execute(self):
        repo = UserRepo()
        return repo.fetch()
`
      ),
      file(
        'app/routes.py',
        'python',
        `from .service import UserService

@app.get('/users')
def list_users():
    service = UserService()
    return service.run()
`
      )
    ],
    requirements: [],
    planSteps: [],
    changedFiles: []
  })

  assert.deepEqual(
    model.classes.map((item) => item.name).sort(),
    ['BaseService', 'UserRepo', 'UserService']
  )
  const service = model.classes.find((item) => item.name === 'UserService')!
  assert.deepEqual(service.extends, ['app/service.py#BaseService'])
  const repo = model.classes.find((item) => item.name === 'UserRepo')!
  assert.deepEqual(repo.usedBy, ['app/service.py#UserService'])

  const entry = model.entryPoints.find((item) => item.kind === 'http')!
  assert.equal(entry.detail, 'GET /users')
  assert.equal(entry.methodName, 'list_users')
  assert.ok(entry.reaches.includes('app/service.py#BaseService.run'))
  assert.ok(entry.reaches.includes('app/service.py#UserService.execute'))
  assert.ok(entry.reaches.includes('app/service.py#UserRepo.fetch'))

  const execute = model.methods.find((item) => item.id === 'app/service.py#UserService.execute')!
  assert.deepEqual(execute.calls, ['app/service.py#UserRepo.fetch'])
  assert.ok(execute.reachedByEntryPoints.includes('app/routes.py#list_users'))

  const impact = simulateCodeGraphImpact(
    model,
    { kind: 'method', id: 'app/service.py#UserRepo.fetch' },
    'modify'
  )
  assert.ok(impact.transitiveCallers.includes('app/service.py#BaseService.run'))
  assert.ok(impact.entryPoints.includes('app/routes.py#list_users'))
})

test('analyzes Java Spring routes, inheritance and what-if impact', () => {
  const model = assembleCodeGraph({
    files: [
      file(
        'src/main/java/com/acme/UserController.java',
        'java',
        `package com.acme;
import com.acme.service.UserService;
@RestController
@RequestMapping("/api/users")
public class UserController {
  private final UserService userService;
  public UserController(UserService userService) { this.userService = userService; }
  @GetMapping("/list")
  public List<String> list() { return userService.findAll(); }
}
`
      ),
      file(
        'src/main/java/com/acme/service/UserService.java',
        'java',
        `package com.acme.service;
public class UserService extends BaseService implements Auditable {
  @Override
  public List<String> findAll() { return List.of(); }
}
`
      ),
      file(
        'src/main/java/com/acme/service/BaseService.java',
        'java',
        `package com.acme.service;
public abstract class BaseService {
  public abstract void audit();
}
`
      ),
      file(
        'src/main/java/com/acme/service/Auditable.java',
        'java',
        `package com.acme.service;
public interface Auditable {
  void audit();
}
`
      )
    ],
    requirements: [],
    planSteps: [],
    changedFiles: []
  })

  const service = model.classes.find((item) => item.name === 'UserService')!
  assert.deepEqual(service.extends, ['src/main/java/com/acme/service/BaseService.java#BaseService'])
  assert.deepEqual(service.implements, ['src/main/java/com/acme/service/Auditable.java#Auditable'])
  const controller = model.classes.find((item) => item.name === 'UserController')!
  assert.ok(controller.dependsOn.includes('src/main/java/com/acme/service/UserService.java#UserService'))
  assert.deepEqual(service.usedBy, ['src/main/java/com/acme/UserController.java#UserController'])

  const entry = model.entryPoints.find((item) => item.kind === 'http')!
  assert.equal(entry.detail, 'GET /api/users/list')
  assert.equal(entry.methodName, 'list')
  assert.ok(entry.reaches.includes('src/main/java/com/acme/service/UserService.java#UserService.findAll'))

  const list = model.methods.find((item) => item.name === 'list' && item.className === 'UserController')!
  assert.deepEqual(list.calls, ['src/main/java/com/acme/service/UserService.java#UserService.findAll'])

  const impact = simulateCodeGraphImpact(
    model,
    { kind: 'method', id: 'src/main/java/com/acme/service/UserService.java#UserService.findAll' },
    'modify'
  )
  assert.deepEqual(impact.directCallers, [list.id])
  assert.deepEqual(impact.entryPoints, [list.id])
  assert.ok(impact.impactedClasses.includes(controller.id))
})
