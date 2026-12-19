import { describe, expect, it } from 'vitest'
import {
  normaliseSkillBundle, OUTPUT_CONTRACT, parseFrontmatter, parseScreenResult, screeningSystemPrompt,
  skillHasScripts, stripTopFolder,
} from './skill'
import { skillFolderName } from './skills-api'

const SKILL = `---
name: example-screen
description: Screens pitches for Example Fund I.
---
# Screen
Score team, market and traction from 1 to 5.`

describe('screening skill bundle', () => {
  it('reads the frontmatter', () => {
    const fm = parseFrontmatter(SKILL)
    expect(fm.name).toBe('example-screen')
    expect(fm.description).toMatch(/Example Fund I/)
    expect(fm.body).toMatch(/^# Screen/)
  })

  it('takes the name from the frontmatter and refuses paths out of the folder', () => {
    const ok = normaliseSkillBundle({ skillMd: SKILL, files: [{ path: 'references/rubric.md', content: 'rubric' }] })
    expect(ok.ok && ok.bundle.name).toBe('example-screen')
    const bad = normaliseSkillBundle({ skillMd: SKILL, files: [{ path: '../secrets.md', content: 'x' }] })
    expect(bad.ok).toBe(false)
  })

  it('names a skill with no frontmatter', () => {
    const ok = normaliseSkillBundle({ skillMd: '# Just instructions' })
    expect(ok.ok && ok.bundle.name).toBe('deal-screening')
  })

  it('spots scripts, which decide the runner', () => {
    expect(skillHasScripts([{ path: 'scripts/score.py', content: '' }])).toBe(true)
    expect(skillHasScripts([{ path: 'references/rubric.md', content: '' }])).toBe(false)
  })

  it('lifts a zip\'s top folder', () => {
    const out = stripTopFolder([
      { path: 'example-screen/SKILL.md', content: SKILL },
      { path: 'example-screen/references/rubric.md', content: 'rubric' },
    ])
    expect(out.skillMd).toBe(SKILL)
    expect(out.files).toEqual([{ path: 'references/rubric.md', content: 'rubric' }])
  })

  it('puts the skill, its reference files and the contract in the prompt, but not its scripts', () => {
    const p = screeningSystemPrompt({
      skillMd: SKILL,
      files: [{ path: 'references/rubric.md', content: 'RUBRIC' }, { path: 'scripts/score.py', content: 'SCRIPT' }],
    }, 'We back seed-stage software.')
    expect(p).toContain('Score team, market and traction')
    expect(p).toContain('RUBRIC')
    expect(p).not.toContain('SCRIPT')
    expect(p).toContain('seed-stage software')
    expect(p).toContain(OUTPUT_CONTRACT)
  })

  it('makes a folder name the Skills API accepts', () => {
    expect(skillFolderName('Example Screen v2!')).toBe('example-screen-v2')
    expect(skillFolderName('***')).toBe('deal-screening')
  })
})

describe('parseScreenResult', () => {
  it('reads a fenced answer', () => {
    const r = parseScreenResult('Here it is:\n```json\n{"verdict":"advance","fit_score":"strong","summary":"Good team.","fields":{"team":5}}\n```')
    expect(r.ok && r.result).toMatchObject({ verdict: 'advance', fitScore: 'strong', summary: 'Good team.', fields: { team: 5 } })
  })

  it('defaults the fit score from the verdict', () => {
    const r = parseScreenResult({ verdict: 'pass', summary: 'Not for us.' })
    expect(r.ok && r.result.fitScore).toBe('weak')
  })

  it('refuses an answer off the contract', () => {
    expect(parseScreenResult({ verdict: 'yes', summary: 'x' }).ok).toBe(false)
    expect(parseScreenResult({ verdict: 'maybe', fit_score: 'great', summary: 'x' }).ok).toBe(false)
    expect(parseScreenResult({ verdict: 'maybe' }).ok).toBe(false)
    expect(parseScreenResult('no json here').ok).toBe(false)
  })

  it('keeps CRM values only as an object', () => {
    const r = parseScreenResult({ verdict: 'maybe', summary: 'x', affinity: { stage: 'Screen' } })
    expect(r.ok && r.result.affinity).toEqual({ stage: 'Screen' })
    const n = parseScreenResult({ verdict: 'maybe', summary: 'x', affinity: ['nope'] })
    expect(n.ok && n.result.affinity).toBeNull()
  })
})
