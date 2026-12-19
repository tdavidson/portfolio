// Pure metadata for the INBOUND DEALS agent tools — top-of-funnel deal flow. NO server
// imports (the Settings key UI lists these). Handlers live in deals-tools.ts.
//
// THE DISTINCTION THAT MATTERS, and the reason every description below spells it out:
// the fund has two things a person calls a "deal", and they are different tables at
// different stages of one funnel.
//
//   inbound_emails → inbound_deals → (promoted) → diligence_deals → (invested) → companies
//                    ^^^^^^^^^^^^^                 ^^^^^^^^^^^^^^^
//                    THIS FILE                     diligence-tools-manifest.ts
//
// `inbound_deals` is screening: a pitch arrived by email, got scored against the thesis,
// and is waiting on a pass/advance call. `diligence_deals` is the deal room: documents,
// checklist, memo. A tool that blurred them would answer the wrong question silently, so
// the tool names carry the stage and the descriptions say which is which.
//
// The writes do what the Deals page does (lib/deals/service.ts), under the same entity rules. From
// a connected chat each is staged, and applied when the person approves it in the chat.

import type { AgentToolMeta } from '@/lib/accounting/agent-tools-manifest'
import { UPLOADED_FILES_SCHEMA } from './upload-tools-manifest'

export const DEALS_TOOL_MANIFEST: AgentToolMeta[] = [
  {
    name: 'deals_list_inbound',
    description:
      'List INBOUND deal flow — pitches that arrived by email and were screened against the fund thesis, with their fit score ' +
      'and status. This is top-of-funnel screening, BEFORE diligence: for deals in the deal room (documents, checklist, memo) ' +
      'use diligence_list_deals instead.',
    scope: 'read',
    domain: 'deals',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', description: 'Optional: new | reviewing | passed | advancing | met | spam' },
        fit_score: { type: 'string', description: 'Optional: strong | moderate | weak | out_of_thesis' },
        intro_source: { type: 'string', description: 'Optional: referral | cold | warm_intro | accelerator | demo_day | event | other' },
        q: { type: 'string', description: 'Optional: match on company or founder name.' },
        limit: { type: 'number', description: 'Max rows (default 100, max 500).' },
      },
    },
  },
  {
    name: 'deals_inbound_detail',
    description:
      'One inbound deal in full: the company, the founders, how it reached us, who owns it, the thesis-fit analysis, the latest ' +
      'screen with the fund\'s screening skill, any automated research, whether it was promoted into diligence, and the text of ' +
      'the pitch and its attachments (decks included), so an assistant can screen it itself.',
    scope: 'read',
    domain: 'deals',
    inputSchema: {
      type: 'object',
      properties: { deal: { type: 'string', description: 'Inbound deal id, or the company name (matched case-insensitively).' } },
      required: ['deal'],
    },
  },
  {
    name: 'deals_create_inbound',
    description:
      'Add a deal to INBOUND deal flow by hand: a pitch the user heard about outside the fund\'s inbox. It runs through the same ' +
      'analyzer as an emailed pitch, so it lands on the Deals page scored against the thesis (with no server AI key it is saved ' +
      'unanalysed, and you write the analysis with deals_update_inbound). Attach the deck if the user has it: ' +
      'upload it first with deals_deck_upload_url and pass uploaded_files (never ask the person to paste the file into chat; ' +
      'files is only for something under 3 MB you already hold). Confirm the company, founder and pitch with the user first.',
    scope: 'write',
    domain: 'deals',
    inputSchema: {
      type: 'object',
      properties: {
        company_name: { type: 'string' },
        founder_name: { type: 'string' },
        founder_email: { type: 'string' },
        pitch: { type: 'string', description: 'What the company does and why it is interesting, in the user\'s words.' },
        company_url: { type: 'string' },
        intro_source: { type: 'string', description: 'referral | cold | warm_intro | accelerator | demo_day | event | other' },
        referrer_name: { type: 'string' },
        referrer_email: { type: 'string' },
        vehicle: { type: 'string', description: 'The entity the deal is for (name or id). Required unless the user sees every entity.' },
        files: {
          type: 'array',
          description: 'Optional: up to 5 files (a deck, a one-pager), each up to 3 MB, as { filename, content_base64 }.',
          items: { type: 'object', properties: { filename: { type: 'string' }, content_base64: { type: 'string' } }, required: ['filename', 'content_base64'] },
        },
        uploaded_files: UPLOADED_FILES_SCHEMA('deals_deck_upload_url', 'up to 10 MB each, 10 per deal'),
      },
      required: ['company_name', 'founder_name', 'founder_email', 'pitch'],
    },
  },
  {
    name: 'deals_update_inbound',
    description:
      'Move an INBOUND deal: change its pipeline status (new, reviewing, advancing, met, diligence, invested, passed), ' +
      'the entity it belongs to, or who it is assigned to. Also writes its analysis (summary, thesis fit, stage, industry, raise): ' +
      'how an assistant analyses a deal when the fund has no server AI key, or corrects the model\'s. ' +
      'And it saves web research you ran yourself (research: summary, findings, the sources you read), stored where the ' +
      'app\'s own research goes. To open a deal room for it, use deals_promote_to_diligence instead.',
    scope: 'write',
    domain: 'deals',
    inputSchema: {
      type: 'object',
      properties: {
        deal: { type: 'string', description: 'Inbound deal id, or the company name.' },
        status: { type: 'string', description: 'new | reviewing | advancing | met | diligence | invested | passed' },
        vehicle: { type: 'string', description: 'Move it to this entity (name or id).' },
        assigned_to: { type: 'string', description: 'A team member\'s email or name. An empty string unassigns it.' },
        company_summary: { type: 'string', description: 'What the company does, in a few sentences.' },
        thesis_fit_analysis: { type: 'string', description: 'Why it does or does not fit the fund\'s thesis.' },
        thesis_fit_score: { type: 'string', enum: ['strong', 'moderate', 'weak', 'out_of_thesis', 'spam'] },
        stage: { type: 'string' },
        industry: { type: 'string' },
        raise_amount: { type: 'string', description: 'As stated, e.g. "$3M seed".' },
        research: {
          type: 'object',
          description: 'Web research you ran on the company and its founders. Replaces any earlier research on the deal.',
          properties: {
            summary: { type: 'string', description: 'Two or three sentences: what the research found, and how far it bears out the pitch.' },
            findings: {
              type: 'object',
              properties: {
                founder_background: { type: 'string' },
                prior_companies: { type: 'array', items: { type: 'string' } },
                traction_corroboration: { type: 'string', description: 'What public evidence supports or contradicts the claimed traction.' },
                market_context: { type: 'string' },
                red_flags: { type: 'array', items: { type: 'string' } },
                open_questions: { type: 'array', items: { type: 'string' } },
              },
            },
            sources: {
              type: 'array',
              description: 'The pages you actually read. At least one is required.',
              items: { type: 'object', properties: { url: { type: 'string' }, title: { type: 'string' } }, required: ['url'] },
            },
          },
          required: ['summary', 'sources'],
        },
      },
      required: ['deal'],
    },
  },
  {
    name: 'deals_research_inbound',
    description:
      'Queue external web research on an INBOUND deal (the company, its founders, its market), even one under the fund\'s usual ' +
      'interest bar. It costs model spend and runs in the background; read the result later with deals_inbound_detail.',
    scope: 'write',
    domain: 'deals',
    inputSchema: {
      type: 'object',
      properties: { deal: { type: 'string', description: 'Inbound deal id, or the company name.' } },
      required: ['deal'],
    },
  },
  {
    name: 'deals_research_status',
    description:
      'Whether external research on an inbound deal has finished: queued, running, done or failed, and the research once done. ' +
      'Pass the job_id deals_research_inbound returned, or the deal.',
    scope: 'read',
    domain: 'deals',
    inputSchema: {
      type: 'object',
      properties: { job_id: { type: 'string', description: 'The job id a tool returned (its job.id).' }, deal: { type: 'string', description: 'Inbound deal id, or the company name.' } },
    },
  },
  {
    name: 'deals_screen',
    description:
      'Screen an INBOUND deal with the fund\'s own screening skill (the one uploaded in Settings → Deal screening), on the app\'s ' +
      'worker with the fund\'s AI key. New deals are screened automatically on arrival; use this to screen one again (after the ' +
      'skill changed, say). Runs in the background: read it with deals_screen_status. With no server AI key, run the skill ' +
      'yourself instead: deals_screening_skill, then deals_save_screen.',
    scope: 'write',
    domain: 'deals',
    inputSchema: {
      type: 'object',
      properties: { deal: { type: 'string', description: 'Inbound deal id, or the company name.' } },
      required: ['deal'],
    },
  },
  {
    name: 'deals_screen_status',
    description:
      'Whether the screen of an inbound deal has finished (queued, running, done or failed), and the screen once done: verdict ' +
      '(advance | maybe | pass), fit score, summary, report and the skill\'s fields. Pass the job_id deals_screen returned, or the deal.',
    scope: 'read',
    domain: 'deals',
    inputSchema: {
      type: 'object',
      properties: { job_id: { type: 'string', description: 'The job id a tool returned (its job.id).' }, deal: { type: 'string', description: 'Inbound deal id, or the company name.' } },
    },
  },
  {
    name: 'deals_screening_skill',
    description:
      'The fund\'s deal screening skill: its SKILL.md, its other files, and the output the app expects back. Use it to screen a deal ' +
      'yourself (read the deal with deals_inbound_detail, follow the skill, then save the result with deals_save_screen), so the ' +
      'screen in chat is the same one the app runs.',
    scope: 'read',
    domain: 'deals',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'deals_screening_skill_save',
    description:
      'Admin: change the fund\'s deal screening, as Settings → Deal screening does. Pass skill_md (and any other files of the ' +
      'skill) to save a new version, used for every new deal from then on; turn_off: true to stop screening new deals; ' +
      'default_owner (a team member\'s email or id, or "" for nobody) for the owner of pitches no team member sent on.',
    scope: 'write',
    domain: 'deals',
    inputSchema: {
      type: 'object',
      properties: {
        skill_md: { type: 'string', description: 'The skill\'s SKILL.md, frontmatter included.' },
        files: {
          type: 'array',
          description: 'Other text files of the skill, by path inside the skill folder (e.g. references/rubric.md).',
          items: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
        },
        turn_off: { type: 'boolean', description: 'Stop screening new deals.' },
        default_owner: { type: 'string', description: 'Team member email or id; "" clears it.' },
      },
    },
  },
  {
    name: 'deals_intake_sources',
    description:
      'Admin: the fund\'s intake webhooks (Settings → Deal screening → Intake webhooks), URLs another tool posts deals to as JSON. ' +
      'Each with its field map, the keys it leaves out, default owner, whether it is on, its last posts (deal made, repeat ignored, ' +
      'or failed and why) and last_post_keys, the key names of its latest post (a form\'s question titles), to map fields from. ' +
      'The URLs themselves are shown only when made or rotated (deals_intake_source_save).',
    scope: 'read',
    domain: 'deals',
    accessDomain: 'admin',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'deals_intake_source_save',
    description:
      'Admin: make, change, rotate, switch off or delete an intake webhook. With no source, makes one (name required) and returns ' +
      'its URL, shown this once. field_map says which payload field holds each deal field: a key as written (a form question\'s full ' +
      'title) or a path such as company.name or answers[0].value. Unset ones are looked for under common names, then by the words ' +
      'of the keys (a question asking for the company name, website, email, name or a description). Everything else in a post is ' +
      'kept on the deal as its report, except exclude: top-level keys dropped before anything is stored or screened (for example ' +
      'a form\'s questions the fund does not screen on). ' +
      'default_owner is a team member\'s email or id, or "" for the fund\'s default deal owner. rotate: true gives a new URL and ' +
      'stops the old one; active: false switches it off; delete: true removes it.',
    scope: 'write',
    domain: 'deals',
    accessDomain: 'admin',
    inputSchema: {
      type: 'object',
      properties: {
        source: { type: 'string', description: 'The source id or name, to change one. Leave out to make a new one.' },
        name: { type: 'string' },
        field_map: {
          type: 'object',
          description: 'Keys or paths for company_name, company_url, founder_name, founder_email, pitch, referrer_name, referrer_email, owner_email, external_id. Replaces the whole map.',
        },
        exclude: { type: 'array', items: { type: 'string' }, description: 'Top-level keys to leave out of every post (replaces the list; [] clears it).' },
        default_owner: { type: 'string', description: 'Team member email or id; "" for the fund\'s default deal owner.' },
        active: { type: 'boolean' },
        rotate: { type: 'boolean' },
        delete: { type: 'boolean' },
      },
    },
  },
  {
    name: 'deals_affinity_writes',
    description:
      'What screened deals write to the fund\'s Affinity: a screening note, mapped field values and, when the fund allows it, a new ' +
      'list entry. Each is proposed after a screen and waits for approval (status proposed) unless the fund turned on auto-post; ' +
      'then posted, failed (with why), skipped (not in Affinity and creating entries is off) or rejected. Pass deal for one deal\'s ' +
      'writes, or status (default proposed) for the fund\'s.',
    scope: 'read',
    domain: 'deals',
    inputSchema: {
      type: 'object',
      properties: {
        deal: { type: 'string', description: 'Inbound deal id, or the company name.' },
        status: { type: 'string', enum: ['proposed', 'posted', 'failed', 'skipped', 'rejected', 'all'] },
      },
    },
  },
  {
    name: 'deals_affinity_write_decide',
    description:
      'Approve (post now, with the Affinity key of the team member the deal belongs to, else the fund\'s writer) or reject a ' +
      'proposed Affinity write. approve also retries a failed or skipped one. Show the person the note and values first ' +
      '(deals_affinity_writes) and act only on their explicit yes: a posted note cannot be taken back from here.',
    scope: 'write',
    domain: 'deals',
    inputSchema: {
      type: 'object',
      properties: {
        deal: { type: 'string', description: 'Inbound deal id, or the company name.' },
        write_id: { type: 'string', description: 'The write\'s id from deals_affinity_writes. Default: the deal\'s latest one waiting or failed.' },
        action: { type: 'string', enum: ['approve', 'reject'] },
      },
      required: ['deal', 'action'],
    },
  },
  {
    name: 'deals_affinity_settings',
    description:
      'Admin: the fund\'s Affinity write-back settings (Settings → Deal screening → Affinity write-back): on or off, auto-post, ' +
      'whether new companies are added to the list, the list id, the note, field_map (screen value name → Affinity field id), ' +
      'the status a new entry gets per source, the owner field and the writer used when a deal\'s owner has no Affinity key. ' +
      'With list_id, also the list\'s fields read with your own Affinity key.',
    scope: 'read',
    domain: 'deals',
    accessDomain: 'admin',
    inputSchema: { type: 'object', properties: { list_id: { type: 'number', description: 'Read this list\'s fields and options.' } } },
  },
  {
    name: 'deals_affinity_settings_save',
    description:
      'Admin: change the Affinity write-back settings. Only the keys given change. field_map maps a value the screening skill ' +
      'returns under affinity (e.g. pass_reason) to an Affinity field id; the status and owner fields are only ever set on entries ' +
      'the app creates. status_by_source keys: default, email, form, manual, or intake:<webhook id>. writer is a team member\'s ' +
      'email or id, or "" for none.',
    scope: 'write',
    domain: 'deals',
    accessDomain: 'admin',
    inputSchema: {
      type: 'object',
      properties: {
        enabled: { type: 'boolean' },
        auto_post: { type: 'boolean' },
        create_entries: { type: 'boolean' },
        list_id: { type: 'number' },
        write_note: { type: 'boolean' },
        field_map: { type: 'object', description: 'Screen value name → Affinity field id. Replaces the map.' },
        status_field_id: { type: 'number' },
        status_by_source: { type: 'object', description: 'Source → status option text. Replaces the map.' },
        owner_field_id: { type: 'number' },
        writer: { type: 'string', description: 'Team member email or id; "" for none.' },
      },
    },
  },
  {
    name: 'deals_save_screen',
    description:
      'Save a screen you ran yourself with the fund\'s screening skill (deals_screening_skill) on an INBOUND deal. It shows on the ' +
      'deal page like the app\'s own screens, and its fit_score files the deal on the usual scale.',
    scope: 'write',
    domain: 'deals',
    inputSchema: {
      type: 'object',
      properties: {
        deal: { type: 'string', description: 'Inbound deal id, or the company name.' },
        verdict: { type: 'string', enum: ['advance', 'maybe', 'pass'], description: 'advance = take a first meeting; maybe = needs more; pass = no.' },
        fit_score: { type: 'string', enum: ['strong', 'moderate', 'weak', 'out_of_thesis', 'spam'], description: 'The call on the fund\'s usual scale. Optional: defaults from the verdict.' },
        summary: { type: 'string', description: 'Two to four sentences a partner reads first.' },
        report_markdown: { type: 'string', description: 'The full screen as the skill writes it, in Markdown.' },
        fields: { type: 'object', description: 'Scores, ratings or tags the skill produces, as flat key/value pairs.' },
        affinity: { type: 'object', description: 'Only if the skill says what to record in the CRM: the values it would write. Nothing is written to the CRM by this tool.' },
      },
      required: ['deal', 'verdict'],
    },
  },
  {
    name: 'deals_promote_to_diligence',
    description:
      'Open a deal room for an INBOUND deal: creates the diligence deal pre-filled from it (with the fund\'s checklist) and moves ' +
      'the inbound deal to diligence. Returns the diligence deal id for the diligence_* tools.',
    scope: 'write',
    domain: 'deals',
    // The same gate as the web route: it creates a diligence record.
    accessDomain: 'diligence',
    inputSchema: {
      type: 'object',
      properties: { deal: { type: 'string', description: 'Inbound deal id, or the company name.' } },
      required: ['deal'],
    },
  },
]
