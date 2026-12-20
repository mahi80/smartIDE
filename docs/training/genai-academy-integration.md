# SmartIDE as the Development Environment for the GenAI Engineering Academy

**Program owner:** Mahi  
**Program duration:** 8 weeks / 40 practical sessions  
**Delivery:** Live instructor-led + self-paced  
**Language:** Python-first  
**Published course fee:** ₹25,000 per participant

## Purpose
SmartIDE is the primary practical engineering workspace for the academy. Learners will use it to understand unfamiliar repositories, plan implementation, write and review code, run tests, inspect evidence, and work with GitHub. It is the environment in which the course is taught—not a substitute for learning software engineering fundamentals.

## Curriculum integration

| Phase | Course focus | SmartIDE learning workflow |
|---|---|---|
| Week 1 | Python and LLM foundations | Project navigation, editor, integrated terminal, Git panel, assistant, safe permission presets, review-first edits |
| Week 2 | LLM application engineering | Requirement decomposition, design workspace, implementation plans, structured outputs, prompt experiments |
| Weeks 3–4 | Production RAG | Repository-aware code assistance, ingestion pipelines, retrieval evaluation, test evidence |
| Weeks 5–6 | Agents and enterprise integrations | LangGraph workflows, MCP integrations, tool approvals, Hub workflows, isolated parallel worktrees |
| Week 7 | Production quality | QA mode, isolated test runs, reports, static checks, browser smoke and evidence review |
| Week 8 | Deployment and capstone | Git branching, PR workflow, Docker/cloud deployment, final architecture and evidence presentation |

## Standard learner loop
1. Read the acceptance criteria and understand the business problem.
2. Open the supplied repository in SmartIDE.
3. Ask the assistant to explain the current architecture and identify relevant files.
4. Create a numbered design and an implementation plan.
5. Implement changes in small, reviewable steps.
6. Inspect generated diffs and approve changes deliberately.
7. Run unit tests, type checks, linting and QA; inspect failures.
8. Fix and rerun checks; collect evidence.
9. Commit a feature branch and submit a pull request.
10. Explain the design, tests, limitations and decisions to the instructor.

## Safety and assessment requirements
- Use the read-only or workspace permission preset for normal exercises. Unrestricted execution requires instructor approval.
- Do not paste API keys, access tokens, passwords or private certificates into prompts, source files or commits.
- Keep secrets in local encrypted settings or environment variables; exclude local .env files from Git.
- Use synthetic data only. Do not use real patient, personal, financial or confidential enterprise data in course projects.
- AI-generated code must be reviewed, tested and understood by the learner.
- Parallel agents must use isolated worktrees or branches; inspect diffs before merge.
- Grade learners on reasoning, correctness, tests, security and maintainability—not on the amount of AI-generated code.

## Instructor setup checklist
Before a cohort starts, verify the currently published SmartIDE installation instructions and release notes, operating-system compatibility, Git, Python 3.11+, model-provider configuration, local permissions and any API quotas. Product capabilities and install instructions can evolve; use the upstream README as the source of truth.

## SmartIDE reference
https://github.com/mahi80/smartIDE

The upstream README describes the current feature set and provides an 86-second feature-tour demo. The academy's own promo video and Week 1 student labs are maintained in the separate training repository/package.
